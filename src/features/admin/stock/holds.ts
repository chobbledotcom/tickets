import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  createStockHold,
  readHoldAvailability,
  releaseStockHold,
} from "#db/stock/holds.ts";
import { getStockItem, type StockItem } from "#db/stock/items.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { t } from "#i18n";
import { formReturnPath } from "#routes/admin/login-return.ts";
import { destinationRoutes } from "#routes/admin/route-tables.ts";
import { createIdEntityHandler } from "#routes/entity.ts";
import {
  errorRedirect,
  htmlResponse,
  infoRedirect,
  notFoundResponse,
  redirect,
} from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { readHoldForm } from "#shared/stock/hold-wire.ts";
import { holdState, type StockHold } from "#shared/stock/holds.ts";
import { quantityExceedsUnit } from "#shared/stock/primitives.ts";
import { revisionIsStale } from "#shared/stock/revision.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { stockHoldReviewPage } from "#templates/admin/stock/holds.tsx";
import type { AdminSession } from "#types";
import { holdFailureMessage, holdFailureStatus } from "./hold-errors.ts";
import { probeEntityId } from "./link-actions.ts";

const invalidFields: Record<string, string> = {
  heldFor: "stock.hold.error.name",
  lastDay: "stock.hold.error.date",
  quantity: "stock.kit.quantity_invalid",
};

const replayMessages = {
  expired: "stock.hold.replay.expired",
  open: "stock.hold.replay.open",
  released: "stock.hold.replay.released",
  transferred: "stock.hold.replay.transferred",
} satisfies Record<StockHold["outcome"] | "expired", string>;

const reviewHold = async (
  page: {
    item: StockItem;
    session: AdminSession;
    today: DateString;
    timezone: string;
  },
  details: Pick<
    StockHold,
    "heldFor" | "lastDay" | "quantity" | "revision" | "stockItemId"
  >,
  correct: (message: string, status?: number) => Response,
) => {
  const { item, today, timezone } = page;
  const { lastDay, quantity, revision, stockItemId } = details;
  if (lastDay < today) return correct(t("stock.hold.error.date"));
  if (revisionIsStale(item, revision)) {
    return correct(t("stock.hold.error.stale"), 409);
  }
  if (quantityExceedsUnit(item.trackingMode, quantity)) {
    return correct(t("stock.item.error.quantity_unit"));
  }
  const view = await readHoldAvailability(
    { firstDay: today, lastDay, quantity, stockItemId },
    timezone,
  );
  if (!view.ok) return notFoundResponse();
  if (revisionIsStale(view.value, revision)) {
    return correct(t("stock.hold.error.stale"), 409);
  }
  const { available, conflictDay } = view.value;
  if (quantity > available) {
    const error = holdFailureMessage({
      available,
      code: "hold_unavailable",
      conflictDay,
    });
    return correct(error, 409);
  }
  const values = { ...details, idempotencyKey: crypto.randomUUID() };
  return htmlResponse(stockHoldReviewPage({ ...page, available, values }));
};

const create = createIdEntityHandler(getStockItem)(
  formGuardAt("stockItemHold"),
)(async (item, session, form) => {
  const stockItemId = item.id;
  const timezone = settingsRead.timezone;
  const today = todayDateInTz(timezone);
  const page = { item, session, timezone, today };
  const correct = (error: string, status = 400) => {
    const values = {
      heldFor: form.getString("heldFor"),
      lastDay: form.getString("lastDay"),
      quantity: form.getString("quantity"),
    };
    return htmlResponse(
      stockHoldReviewPage({ ...page, error, values }),
      status,
    );
  };
  const parsed = readHoldForm("create", form);
  if (!parsed.success) {
    const field = String(parsed.issues[0].path?.[0]?.key);
    const message = Object.hasOwn(invalidFields, field)
      ? invalidFields[field]
      : undefined;
    return correct(t(message ?? "stock.allocation.error.invalid_request"));
  }
  const { quantity, heldFor, lastDay, revision } = parsed.output;
  const details = { heldFor, lastDay, quantity, revision, stockItemId };
  if (parsed.output.intent === "review") {
    return reviewHold(page, details, correct);
  }
  // The transaction must check a prior success before it checks today's stock.
  const result = await createStockHold({
    ...details,
    idempotencyKey: parsed.output.idempotencyKey,
  });
  if (!result.ok) {
    return correct(
      holdFailureMessage(result.error),
      holdFailureStatus[result.error.code],
    );
  }
  const { hold, replayed } = result.value;
  const target = adminPath("stockItem", { id: stockItemId });
  if (!replayed)
    return redirect(target, t("stock.hold.created", { id: hold.id }), true);
  const key = replayMessages[holdState(hold, today)];
  return infoRedirect(
    target,
    t(key, { day: formatDateLabel(hold.lastDay), id: hold.id }),
  );
});

const release = createIdEntityHandler(
  probeEntityId(stockRowExistsPrimary(tables.stock_items)),
)(formGuardAt("stockItemHoldRelease"))(async (stockItemId, _session, form) => {
  const target = formReturnPath(
    form,
    "returnTo",
    adminPath("stockItem", { id: stockItemId }),
  );
  const parsed = readHoldForm("release", form);
  if (!parsed.success)
    return errorRedirect(target, t("stock.allocation.error.invalid_request"));
  const { holdId, revision } = parsed.output;
  const result = await releaseStockHold({ holdId, revision, stockItemId });
  return result.ok
    ? redirect(target, t("stock.hold.released", { id: holdId }), true)
    : errorRedirect(target, holdFailureMessage(result.error));
});

export const holdRoutes = destinationRoutes({
  stockItemHold: { post: create },
  stockItemHoldRelease: { post: release },
});

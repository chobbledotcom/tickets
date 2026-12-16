// effects: pure
/// <reference lib="dom" />
/**
 * JSON transport, race-guarded request tracking, and write commands
 * (`inspect`, `move`, `transition`) for `/admin/stock/scanner`.
 */

import * as v from "valibot";
import { compact } from "#fp";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { destinationChanged } from "#shared/stock/hierarchy.ts";
import { ScannerMoveResponseSchema } from "#shared/stock/move-receipt.ts";
import type { StockScanMode } from "#shared/stock/scanner.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import {
  ScannerInspectItemSchema,
  ScannerInspectLocationSchema,
  ScannerInspectResponseSchema,
  ScannerTransitionResponseSchema,
  StockLocationOverloadConflictSchema,
} from "#shared/stock/wire.ts";
import { showConfirm } from "#src/ui/client/confirm-dialog.ts";
import { jsonPostInit } from "#src/ui/client/dom.ts";
import type { QrCameraLoop } from "#src/ui/client/qr-camera.ts";
import type { Say } from "#src/ui/client/scanner-messages.ts";
import {
  type AuditWireItem,
  formatOverloadDetails,
  type InspectViewOptions,
  type InspectWireLocation,
} from "#src/ui/client/stock-scanner-view.ts";

const INSPECT_API = "/api/admin/warehouse/inspect";

type HttpResult = { readonly body: unknown; readonly status: number };

/** One request and its JSON answer, or null when no answer came. A lost
 *  connection and a server fault both give null: the page offers a retry. */
export const requestJson = async (
  url: string,
  init?: RequestInit,
): Promise<HttpResult | null> => {
  // A fetch that rejects never reached the server.
  const res = await fetch(url, init).catch(() => null);
  return res === null || res.status >= 500
    ? null
    : { body: parseJsonOrNull(await res.text()), status: res.status };
};

const ApiErrorBodySchema = v.object({ error: v.string() });

const apiErrorText = (body: unknown, fallback: string): string => {
  const parsed = v.safeParse(ApiErrorBodySchema, body);
  return parsed.success ? parsed.output.error : fallback;
};

const newIdempotencyKey = (): string => crypto.randomUUID().replaceAll("-", "");

export type ScannerState = {
  auditExpected: AuditWireItem[];
  auditLocation: InspectWireLocation["location"] | null;
  auditScanned: AuditWireItem[];
  cameraLoop: QrCameraLoop | null;
  mode: StockScanMode;
  pendingRetry: (() => Promise<void>) | null;
  putawayTarget: { id: number; path: string } | null;
  requestSeq: number;
};

export type ScannerContext = InspectViewOptions & {
  readonly ambiguousEl: HTMLElement;
  readonly auditClearBtn: HTMLButtonElement;
  readonly auditTargetEl: HTMLElement;
  readonly clearAmbiguous: () => void;
  readonly clearRetry: () => void;
  readonly csrfToken: string;
  readonly eventSelect: HTMLSelectElement;
  readonly includeAccessoriesEl: HTMLInputElement;
  readonly isCurrent: (seq: number) => boolean;
  readonly nextSeq: () => number;
  readonly offerInspect: (itemId: number) => void;
  readonly offerRetry: (retry: () => Promise<void>) => void;
  readonly panelEl: HTMLElement;
  readonly putawayClearBtn: HTMLButtonElement;
  readonly putawayTargetEl: HTMLElement;
  readonly renderAudit: () => void;
  readonly say: Say;
  readonly state: ScannerState;
};

export const sendTracked = async (
  ctx: ScannerContext,
  call: () => Promise<HttpResult | null>,
  retry: () => Promise<void>,
): Promise<(HttpResult & { readonly seq: number }) | null> => {
  const seq = ctx.nextSeq();
  ctx.clearRetry();
  const res = await call();
  if (!ctx.isCurrent(seq)) return null;
  if (res === null) {
    ctx.offerRetry(retry);
    return null;
  }
  return { ...res, seq };
};

export const parseOkOrSayError = <Schema extends v.GenericSchema>(
  ctx: ScannerContext,
  res: HttpResult,
  schema: Schema,
): v.InferOutput<Schema> | null => {
  if (res.status === 200) return v.parse(schema, res.body);
  ctx.say(apiErrorText(res.body, ctx.wording.word("pageError")), "error");
  return null;
};

const fetchInspect = async <Schema extends v.GenericSchema>(
  ctx: ScannerContext,
  kind: StockTargetKind,
  id: number,
  schema: Schema,
  retry: () => Promise<void>,
): Promise<v.InferOutput<Schema> | null> => {
  const url = `${INSPECT_API}?kind=${kind}&id=${id}`;
  const res = await sendTracked(ctx, () => requestJson(url), retry);
  return res === null ? null : parseOkOrSayError(ctx, res, schema);
};

export const loadInspect = (
  ctx: ScannerContext,
  kind: StockTargetKind,
  id: number,
  retry: () => Promise<void>,
) => fetchInspect(ctx, kind, id, ScannerInspectResponseSchema, retry);

const inspectKind =
  <Schema extends v.GenericSchema>(kind: StockTargetKind, schema: Schema) =>
  (ctx: ScannerContext, id: number, retry: () => Promise<void>) =>
    fetchInspect(ctx, kind, id, schema, retry);

export const inspectItem = inspectKind("stock_item", ScannerInspectItemSchema);
export const inspectLocation = inspectKind(
  "stock_location",
  ScannerInspectLocationSchema,
);

const postStockItemAction = (
  ctx: ScannerContext,
  itemId: number,
  action: "move" | "transition",
  body: unknown,
  retry: () => Promise<void>,
) =>
  sendTracked(
    ctx,
    () =>
      requestJson(
        `/api/admin/stock-items/${itemId}/${action}`,
        jsonPostInit(ctx.csrfToken, body),
      ),
    retry,
  );

type ActionFeedback = {
  readonly banner: string;
  readonly inspectItemId?: number;
};

const moveFeedback = (
  ctx: ScannerContext,
  parsed: v.InferOutput<typeof ScannerMoveResponseSchema>,
  args: MoveCommandArgs,
): ActionFeedback => {
  const { receipt } = parsed;
  const legacy = receipt.kind === "legacy_unknown";
  const changed = destinationChanged(
    legacy ? args.locationId : receipt.destination_id,
    legacy ? args.locationPath : receipt.destination_path,
    parsed.item.location_id,
    parsed.current_location_path,
  );
  const nowAt = changed
    ? ctx.wording.format("movedNowAt", { path: parsed.current_location_path })
    : null;
  if (legacy) {
    return {
      banner: compact([
        ctx.wording.format("movedLegacyUnknown", {
          path: args.locationPath,
          sku: args.sku,
        }),
        nowAt,
      ]).join(" "),
      inspectItemId: args.itemId,
    };
  }
  const banner = compact([
    ctx.wording.format(parsed.replayed ? "movedReplayed" : "movedOk", {
      path: receipt.destination_path,
      sku: receipt.sku,
    }),
    ...receipt.partial_moves.map(({ count, out, sku }) =>
      ctx.wording.format("partialReceipt", { count, out, sku }),
    ),
    receipt.moved_accessories.length > 0
      ? ctx.wording.format("accessoriesMoved", {
          count: receipt.moved_accessories.length,
        })
      : null,
    receipt.skipped_accessories.length > 0
      ? ctx.wording.format("accessoriesSkipped", {
          count: receipt.skipped_accessories.length,
        })
      : null,
    ...receipt.skipped_accessories.map(
      ({ sku, reason }) => `${sku}: ${ctx.wording.word(`skip_${reason}`)}`,
    ),
    nowAt,
  ]).join(" ");
  return changed ? { banner, inspectItemId: args.itemId } : { banner };
};

export const parseConflict =
  <Schema extends v.GenericSchema>(schema: Schema) =>
  (res: HttpResult): v.InferOutput<Schema> | null => {
    const parsed = res.status === 409 ? v.safeParse(schema, res.body) : null;
    return parsed?.success ? parsed.output : null;
  };

const parseOverloadConflict = parseConflict(
  StockLocationOverloadConflictSchema,
);

type ItemCommandBase = {
  idempotencyKey: string;
  itemId: number;
  revision: number;
  sku: string;
};

/** Build a fresh idempotent command identity for one stock item row. */
export const itemCommandOf = (item: {
  readonly id: number;
  readonly revision: number;
  readonly sku: string;
}): ItemCommandBase => ({
  idempotencyKey: newIdempotencyKey(),
  itemId: item.id,
  revision: item.revision,
  sku: item.sku,
});

type ActionSchema = v.GenericSchema<unknown, { readonly replayed: boolean }>;

type ActionSuccess<Schema extends ActionSchema> = (
  parsed: v.InferOutput<Schema>,
) => void;

type ConflictDecision =
  | { readonly kind: "pass" }
  | { readonly kind: "retry"; readonly fields: Record<string, unknown> }
  | { readonly kind: "stop" };

type ActionSpec<Schema extends ActionSchema> = {
  readonly fields: Record<string, unknown>;
  readonly feedback: (parsed: v.InferOutput<Schema>) => ActionFeedback;
  readonly onConflict?: (
    res: HttpResult & { readonly seq: number },
  ) => Promise<ConflictDecision>;
};

const handleActionResponse = async <Schema extends ActionSchema>(
  ctx: ScannerContext,
  res: HttpResult & { readonly seq: number },
  schema: Schema,
  spec: ActionSpec<Schema>,
  retryWith: (extra: Record<string, unknown>) => Promise<void>,
  onSuccess?: ActionSuccess<Schema>,
): Promise<void> => {
  if (spec.onConflict !== undefined) {
    const decision = await spec.onConflict(res);
    if (decision.kind === "stop") return;
    if (decision.kind === "retry") return retryWith(decision.fields);
  }
  const parsed = parseOkOrSayError(ctx, res, schema);
  if (parsed === null) return;
  const { banner, inspectItemId } = spec.feedback(parsed);
  ctx.say(banner, parsed.replayed ? "warning" : "success");
  if (inspectItemId !== undefined) ctx.offerInspect(inspectItemId);
  onSuccess?.(parsed);
};

const defineItemAction =
  <Args extends ItemCommandBase, Schema extends ActionSchema>(
    action: "move" | "transition",
    schema: Schema,
    build: (ctx: ScannerContext, args: Args) => ActionSpec<Schema>,
  ) =>
  (
    ctx: ScannerContext,
    args: Args,
    onSuccess?: ActionSuccess<Schema>,
  ): Promise<void> => {
    const spec = build(ctx, args);
    const send = async (payload: Record<string, unknown>): Promise<void> => {
      const res = await postStockItemAction(
        ctx,
        args.itemId,
        action,
        payload,
        // recursion-ignore: user-triggered retry button callback
        () => send(payload),
      );
      if (res === null) return;
      await handleActionResponse(
        ctx,
        res,
        schema,
        spec,
        // recursion-ignore: single confirmed overload retry
        (extra) => send({ ...payload, ...extra }),
        onSuccess,
      );
    };
    return send({
      idempotency_key: args.idempotencyKey,
      revision: args.revision,
      ...spec.fields,
    });
  };

type MoveCommandArgs = ItemCommandBase & {
  includeAccessories: boolean;
  locationId: number;
  locationPath: string;
};

export const runMove = defineItemAction(
  "move",
  ScannerMoveResponseSchema,
  (ctx, args: MoveCommandArgs) => ({
    feedback: (parsed) => moveFeedback(ctx, parsed, args),
    fields: {
      allow_overload: false,
      include_accessories: args.includeAccessories,
      location_id: args.locationId,
    },
    onConflict: async (res): Promise<ConflictDecision> => {
      const overload = parseOverloadConflict(res);
      if (overload === null) return { kind: "pass" };
      const details = formatOverloadDetails(overload.overload, ctx.wording);
      const confirmed = await showConfirm(
        ctx.wording.format("overloadConfirm", {
          details,
          path: overload.overload.location_path,
        }),
      );
      return ctx.isCurrent(res.seq) && confirmed
        ? { fields: { allow_overload: true }, kind: "retry" }
        : { kind: "stop" };
    },
  }),
);

type TransitionCommandArgs = ItemCommandBase & { event: string };

export const runTransition = defineItemAction(
  "transition",
  ScannerTransitionResponseSchema,
  (ctx, args: TransitionCommandArgs) => ({
    feedback: (parsed) => ({
      banner: ctx.wording.format(
        parsed.replayed ? "statusUpdatedReplayed" : "statusUpdated",
        {
          sku: parsed.item.sku,
          status: ctx.wording.word(`itemStatus_${parsed.item.status}`),
        },
      ),
    }),
    fields: { event: args.event },
  }),
);

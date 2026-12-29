// effects: pure
/// <reference lib="dom" />
/**
 * JSON transport, race-guarded request tracking, and write commands
 * (`inspect`, `move`, `transition`) for `/admin/stock/scanner`.
 */

import * as v from "valibot";
import { compact } from "#fp";
import type { RecordCell } from "#shared/fp-cells.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import type { StockScanMode } from "#shared/stock/scanner.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import {
  ScannerInspectItemSchema,
  ScannerInspectLocationSchema,
  ScannerInspectResponseSchema,
  ScannerMoveResponseSchema,
  ScannerTransitionResponseSchema,
  StockLocationOverloadConflictSchema,
} from "#shared/stock/wire.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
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

type Retry = () => Promise<void>;
type RetryReason = "networkError" | "serverError" | "pageError";
type HttpResult = {
  readonly body: unknown;
  readonly retry: Retry;
  readonly status: number;
};

/** A lost reply does not tell us whether the server saved a write. */
const requestJson = async (
  url: string,
  retry: Retry,
  init?: RequestInit,
): Promise<HttpResult | RetryReason> => {
  const res = await fetch(url, init).catch(() => null);
  if (res === null) return "networkError";
  if (res.status >= 500) return "serverError";
  const text = await res.text().catch(() => null);
  if (text === null) return "networkError";
  return { body: parseJsonOrNull(text), retry, status: res.status };
};

const ApiErrorBodySchema = v.object({ error: v.string() });

const newIdempotencyKey = (): string => crypto.randomUUID().replaceAll("-", "");

export type ScannerState = {
  auditExpected: AuditWireItem[];
  auditLocation: InspectWireLocation["location"] | null;
  auditScanned: AuditWireItem[];
  cameraLoop: QrCameraLoop | null;
  mode: StockScanMode;
  putawayTarget: { id: number; path: string } | null;
};

export type ScannerContext = InspectViewOptions & {
  readonly ambiguousEl: HTMLElement;
  readonly auditClearBtn: HTMLButtonElement;
  readonly auditTargetEl: HTMLElement;
  readonly csrfToken: string;
  readonly eventSelect: HTMLSelectElement;
  readonly includeAccessoriesEl: HTMLInputElement;
  readonly isCurrent: () => boolean;
  readonly offerRetry: (retry: Retry, reason: RetryReason) => void;
  readonly panelEl: HTMLElement;
  readonly putawayClearBtn: HTMLButtonElement;
  readonly putawayTargetEl: HTMLElement;
  readonly renderAudit: () => void;
  readonly say: Say;
  readonly state: RecordCell<ScannerState>;
};

export const sendTracked = async (
  ctx: ScannerContext,
  url: string,
  retry: Retry,
  init?: RequestInit,
): Promise<HttpResult | null> => {
  const res = await requestJson(url, retry, init);
  if (!ctx.isCurrent()) return null;
  if (typeof res === "string") {
    ctx.offerRetry(retry, res);
    return null;
  }
  return res;
};

export const parseOkOrSayError = <Schema extends v.GenericSchema>(
  ctx: ScannerContext,
  res: HttpResult,
  schema: Schema,
): v.InferOutput<Schema> | null => {
  if (res.status === 200) {
    const parsed = parseOrNull(schema, res.body);
    if (parsed === null) ctx.offerRetry(res.retry, "pageError");
    return parsed;
  }
  const error = parseOrNull(ApiErrorBodySchema, res.body)?.error;
  ctx.say(error ?? ctx.wording.word("pageError"), "error");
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
  const res = await sendTracked(ctx, url, retry);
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

const moveMessage = (
  ctx: ScannerContext,
  parsed: v.InferOutput<typeof ScannerMoveResponseSchema>,
  sku: string,
  locationPath: string,
): string =>
  compact([
    ctx.wording.format(parsed.replayed ? "movedReplayed" : "movedOk", {
      path: locationPath,
      sku,
    }),
    parsed.moved_accessories.length > 0
      ? ctx.wording.format("accessoriesMoved", {
          count: parsed.moved_accessories.length,
        })
      : null,
    parsed.skipped_accessories.length > 0
      ? ctx.wording.format("accessoriesSkipped", {
          count: parsed.skipped_accessories.length,
        })
      : null,
    ...(parsed.partial_moves?.map((move) =>
      ctx.wording.format("partialMove", move),
    ) ?? []),
  ]).join(" ");

export const parseConflict =
  <Schema extends v.GenericSchema>(schema: Schema) =>
  (res: HttpResult): v.InferOutput<Schema> | null =>
    res.status === 409 ? parseOrNull(schema, res.body) : null;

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
) => void | Promise<void>;

type ConflictDecision =
  | { readonly kind: "pass" }
  | { readonly kind: "retry"; readonly fields: Record<string, unknown> }
  | { readonly kind: "stop" };

type ActionSpec<Schema extends ActionSchema> = {
  readonly fields: Record<string, unknown>;
  readonly formatBanner: (parsed: v.InferOutput<Schema>) => string;
  readonly onConflict?: (res: HttpResult) => Promise<ConflictDecision>;
};

const handleActionResponse = async <Schema extends ActionSchema>(
  ctx: ScannerContext,
  res: HttpResult,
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
  ctx.say(spec.formatBanner(parsed), parsed.replayed ? "warning" : "success");
  await onSuccess?.(parsed);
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
    const url = `/api/admin/stock-items/${args.itemId}/${action}`;
    const send = async (payload: Record<string, unknown>): Promise<void> => {
      const res = await sendTracked(
        ctx,
        url,
        // recursion-ignore: only the operator can retry
        () => send(payload),
        jsonPostInit(ctx.csrfToken, payload),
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
    fields: {
      allow_overload: false,
      include_accessories: args.includeAccessories,
      location_id: args.locationId,
    },
    formatBanner: (parsed) =>
      moveMessage(ctx, parsed, args.sku, args.locationPath),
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
      return ctx.isCurrent() && confirmed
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
    fields: { event: args.event },
    formatBanner: (parsed) =>
      ctx.wording.format(
        parsed.replayed ? "statusUpdatedReplayed" : "statusUpdated",
        {
          sku: parsed.item.sku,
          status: ctx.wording.word(`itemStatus_${parsed.item.status}`),
        },
      ),
  }),
);

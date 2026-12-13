// effects: pure
/// <reference lib="dom" />
/**
 * JSON transport, race-guarded request tracking, and write commands
 * (`inspect`, `move`, `transition`) for `/admin/stock/scanner`.
 */

import * as v from "valibot";
import { parseJsonOrNull } from "#shared/read-json.ts";
import type { StockScanMode } from "#shared/stock/scanner.ts";
import {
  ScannerInspectItemSchema,
  ScannerInspectLocationSchema,
  ScannerInspectResponseSchema,
  ScannerMoveResponseSchema,
  ScannerTransitionResponseSchema,
  StockLocationOverloadConflictSchema,
} from "#shared/stock/wire.ts";
import { showConfirm } from "#src/ui/client/confirm-dialog.ts";
import type { QrCameraLoop } from "#src/ui/client/qr-camera.ts";
import type { StatusType } from "#src/ui/client/scanner-messages.ts";
import {
  ApiErrorBodySchema,
  type AuditWireItem,
  formatOverloadDetails,
  type InspectViewOptions,
  type InspectWireLocation,
} from "#src/ui/client/stock-scanner-view.ts";

const INSPECT_API = "/api/admin/warehouse/inspect";

export type HttpResult = { readonly body: unknown; readonly status: number };

export type JsonCallResult =
  | (HttpResult & { readonly kind: "http" })
  | { readonly kind: "network" };

const fetchOrNull = async (
  url: string,
  init: RequestInit,
): Promise<Response | null> => {
  try {
    return await fetch(url, { credentials: "same-origin", ...init });
  } catch {
    return null;
  }
};

export const requestJson = async (
  url: string,
  init: RequestInit,
): Promise<JsonCallResult> => {
  const res = await fetchOrNull(url, init);
  if (res === null || res.status >= 500) return { kind: "network" };
  return {
    body: parseJsonOrNull(await res.text()),
    kind: "http",
    status: res.status,
  };
};

export const apiErrorText = (body: unknown, fallback: string): string => {
  const parsed = v.safeParse(ApiErrorBodySchema, body);
  return parsed.success ? parsed.output.error : fallback;
};

export const newIdempotencyKey = (): string =>
  crypto.randomUUID().replaceAll("-", "");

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
  readonly offerRetry: (retry: () => Promise<void>) => void;
  readonly panelEl: HTMLElement;
  readonly putawayClearBtn: HTMLButtonElement;
  readonly putawayTargetEl: HTMLElement;
  readonly renderAudit: () => void;
  readonly say: (text: string, type: StatusType) => void;
  readonly state: ScannerState;
};

export const sendTracked = async (
  ctx: ScannerContext,
  call: () => Promise<JsonCallResult>,
  retry: () => Promise<void>,
): Promise<(HttpResult & { readonly seq: number }) | null> => {
  const seq = ctx.nextSeq();
  ctx.clearRetry();
  const res = await call();
  if (!ctx.isCurrent(seq)) return null;
  if (res.kind === "network") {
    ctx.offerRetry(retry);
    return null;
  }
  return { body: res.body, seq, status: res.status };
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
  kind: "stock_item" | "stock_location",
  id: number,
  schema: Schema,
  retry: () => Promise<void>,
): Promise<v.InferOutput<Schema> | null> => {
  const url = `${INSPECT_API}?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(String(id))}`;
  const res = await sendTracked(
    ctx,
    () => requestJson(url, { method: "GET" }),
    retry,
  );
  return res === null ? null : parseOkOrSayError(ctx, res, schema);
};

export const loadInspect = (
  ctx: ScannerContext,
  kind: "stock_item" | "stock_location",
  id: number,
  retry: () => Promise<void>,
) => fetchInspect(ctx, kind, id, ScannerInspectResponseSchema, retry);

const inspectKind =
  <Schema extends v.GenericSchema>(
    kind: "stock_item" | "stock_location",
    schema: Schema,
  ) =>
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
      requestJson(`/api/admin/stock-items/${itemId}/${action}`, {
        body: JSON.stringify(body),
        headers: new Headers([
          ["content-type", "application/json"],
          ["x-csrf-token", ctx.csrfToken],
        ]),
        method: "POST",
      }),
    retry,
  );

const moveMessage = (
  ctx: ScannerContext,
  parsed: v.InferOutput<typeof ScannerMoveResponseSchema>,
  sku: string,
  locationPath: string,
): string =>
  [
    ctx.wording.format(parsed.replayed ? "movedReplayed" : "movedOk", {
      path: locationPath,
      sku,
    }),
    ...(parsed.moved_accessories.length > 0
      ? [
          ctx.wording.format("accessoriesMoved", {
            count: parsed.moved_accessories.length,
          }),
        ]
      : []),
    ...(parsed.skipped_accessories.length > 0
      ? [
          ctx.wording.format("accessoriesSkipped", {
            count: parsed.skipped_accessories.length,
          }),
        ]
      : []),
  ].join(" ");

export const parseConflict =
  <Schema extends v.GenericSchema>(schema: Schema) =>
  (res: HttpResult): v.InferOutput<Schema> | null => {
    const parsed = res.status === 409 ? v.safeParse(schema, res.body) : null;
    return parsed?.success ? parsed.output : null;
  };

const parseOverloadConflict = parseConflict(
  StockLocationOverloadConflictSchema,
);

export type ItemCommandBase = {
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

type ActionSchema = v.GenericSchema<
  unknown,
  { readonly replayed?: boolean | undefined }
>;

type ActionSuccess<Schema extends ActionSchema> = (
  parsed: v.InferOutput<Schema>,
) => void;

type ConflictDecision =
  | { readonly kind: "pass" }
  | { readonly kind: "retry"; readonly fields: Record<string, unknown> }
  | { readonly kind: "stop" };

type ActionSpec<Schema extends ActionSchema> = {
  readonly fields: Record<string, unknown>;
  readonly formatBanner: (parsed: v.InferOutput<Schema>) => string;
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
  ctx.say(spec.formatBanner(parsed), parsed.replayed ? "warning" : "success");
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

export type MoveCommandArgs = ItemCommandBase & {
  allowOverload: boolean;
  includeAccessories: boolean;
  locationId: number;
  locationPath: string;
};

export const runMove = defineItemAction(
  "move",
  ScannerMoveResponseSchema,
  (ctx, args: MoveCommandArgs) => ({
    fields: {
      allow_overload: args.allowOverload,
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
      return ctx.isCurrent(res.seq) && confirmed
        ? { fields: { allow_overload: true }, kind: "retry" }
        : { kind: "stop" };
    },
  }),
);

export type TransitionCommandArgs = ItemCommandBase & { event: string };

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
          status: ctx.statusLabels[parsed.item.status],
        },
      ),
  }),
);

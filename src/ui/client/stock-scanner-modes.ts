// effects: pure
/// <reference lib="dom" />
/**
 * Mode-specific scan dispatch (`inspect`, `putaway`, `status`, `audit`) for
 * `/admin/stock/scanner`.
 */

import { pick } from "@std/collections/pick";
import * as v from "valibot";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import { computeAuditDiff, type StockScanMode } from "#shared/stock/scanner.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import {
  WarehouseScanConflictSchema,
  WarehouseScanResultSchema,
} from "#shared/stock/wire.ts";
import {
  inspectItem,
  inspectLocation,
  itemCommandOf,
  loadInspect,
  parseConflict,
  parseOkOrSayError,
  requestJson,
  runMove,
  runTransition,
  type ScannerContext,
  sendTracked,
} from "#src/ui/client/stock-scanner-api.ts";
import {
  type AuditWireItem,
  formatCapacityLine,
  type InspectWireItem,
  type InspectWireLocation,
  renderAmbiguousChoices,
  renderAuditPanel,
  renderInspected,
  type ScanWireResult,
} from "#src/ui/client/stock-scanner-view.ts";

const SCAN_API = "/api/admin/warehouse/scan";

/** Replace any existing row with the same `id` and append `item`. */
export const upsertById = <Item extends { readonly id: number }>(
  list: readonly Item[],
  item: Item,
): Item[] => [...list.filter((row) => row.id !== item.id), item];

/** Convert an inspected or moved stock item plus its location into an audit row. */
export const toAuditItem = (
  item: Pick<
    InspectWireItem["item"],
    "id" | "name" | "quantity" | "revision" | "sku" | "status"
  >,
  location: { readonly id: number; readonly path: string },
): AuditWireItem => ({
  ...pick(item, ["id", "name", "quantity", "revision", "sku", "status"]),
  location_id: location.id,
  location_path: location.path,
});

const showLockedTarget = (
  ctx: ScannerContext,
  targetEl: HTMLElement,
  clearBtn: HTMLButtonElement,
  label: string,
  banner: string,
): void => {
  // single-assignment-ignore: display locked target location label
  targetEl.textContent = label;
  clearBtn.classList.remove("hidden");
  ctx.state.cameraLoop?.resetLastCode();
  ctx.say(banner, "success");
};

export const inspectAndShow = async (
  ctx: ScannerContext,
  kind: StockTargetKind,
  id: number,
): Promise<void> => {
  const inspected = await loadInspect(ctx, kind, id, () =>
    // recursion-ignore: user-triggered retry button callback
    inspectAndShow(ctx, kind, id),
  );
  if (inspected === null) return;
  renderInspected(ctx.panelEl, inspected, ctx);
};

const warnWord = (
  ctx: ScannerContext,
  key: "auditNeedLocation" | "putawayNeedLocation" | "statusNeedItem",
): void => ctx.say(ctx.wording.word(key), "warning");

/** Shared flow for modes that lock onto a location first and then process items. */
const locationFirstMode = <Target>(spec: {
  readonly getTarget: (ctx: ScannerContext) => Target | null;
  readonly needLocationWord: "auditNeedLocation" | "putawayNeedLocation";
  readonly onItem: (
    ctx: ScannerContext,
    target: Target,
    data: InspectWireItem,
  ) => Promise<void>;
  readonly onLocation: (ctx: ScannerContext, loc: InspectWireLocation) => void;
}) => {
  const run = async (
    ctx: ScannerContext,
    record: ScanWireResult,
  ): Promise<void> => {
    // recursion-ignore: user-triggered retry button callback
    const retry = () => run(ctx, record);
    if (record.kind === "stock_location") {
      const loc = await inspectLocation(ctx, record.id, retry);
      if (loc !== null) spec.onLocation(ctx, loc);
      return;
    }
    const target = spec.getTarget(ctx);
    if (target === null) return warnWord(ctx, spec.needLocationWord);
    const data = await inspectItem(ctx, record.id, retry);
    if (data !== null) await spec.onItem(ctx, target, data);
  };
  return run;
};

const handlePutawayScan = locationFirstMode({
  getTarget: (ctx) => ctx.state.putawayTarget,
  needLocationWord: "putawayNeedLocation",
  onItem: async (ctx, target, data) => {
    await runMove(
      ctx,
      {
        ...itemCommandOf(data.item),
        includeAccessories: ctx.includeAccessoriesEl.checked,
        locationId: target.id,
        locationPath: target.path,
      },
      (moved) => {
        if (moved.item.location_id !== target.id) return;
        const path = moved.current_location_path;
        if (path !== target.path) {
          // single-assignment-ignore: refresh the locked bin after a parent move
          ctx.state.putawayTarget = { id: target.id, path };
        }
        // single-assignment-ignore: refresh the bin label and capacity together
        ctx.putawayTargetEl.textContent = `${path} (${formatCapacityLine(moved.location_capacity, ctx.wording)})`;
      },
    );
  },
  onLocation: (ctx, loc) => {
    // single-assignment-ignore: lock active putaway destination
    ctx.state.putawayTarget = { id: loc.location.id, path: loc.location.path };
    showLockedTarget(
      ctx,
      ctx.putawayTargetEl,
      ctx.putawayClearBtn,
      `${loc.location.path} (${formatCapacityLine(loc.capacity, ctx.wording)})`,
      ctx.wording.format("putawayLocked", { path: loc.location.path }),
    );
  },
});

const handleStatusScan = async (
  ctx: ScannerContext,
  record: ScanWireResult,
): Promise<void> => {
  if (record.kind !== "stock_item") return warnWord(ctx, "statusNeedItem");
  const data = await inspectItem(ctx, record.id, () =>
    // recursion-ignore: user-triggered retry button callback
    handleStatusScan(ctx, record),
  );
  if (data === null) return;
  await runTransition(ctx, {
    ...itemCommandOf(data.item),
    event: v.parse(STOCK_ITEM_MACHINE.EventSchema, ctx.eventSelect.value),
  });
};

const handleAuditScan = locationFirstMode({
  getTarget: (ctx) => ctx.state.auditLocation,
  needLocationWord: "auditNeedLocation",
  onItem: (ctx, _loc, data) => {
    const summary = toAuditItem(data.item, data.location);
    // single-assignment-ignore: append scanned item to active audit session
    ctx.state.auditScanned = upsertById(ctx.state.auditScanned, summary);
    const isExpected = ctx.state.auditExpected.some(
      (item) => item.id === summary.id,
    );
    ctx.say(
      isExpected
        ? ctx.wording.format("auditMatched", { sku: summary.sku })
        : ctx.wording.format("auditUnexpected", {
            path: summary.location_path,
            sku: summary.sku,
          }),
      isExpected ? "success" : "warning",
    );
    ctx.renderAudit();
    return Promise.resolve();
  },
  onLocation: (ctx, loc) => {
    // single-assignment-ignore: start new bin audit session
    ctx.state.auditLocation = loc.location;
    // single-assignment-ignore: store expected bin items
    ctx.state.auditExpected = [...loc.expected_items];
    // single-assignment-ignore: reset scanned audit items
    ctx.state.auditScanned = [];
    showLockedTarget(
      ctx,
      ctx.auditTargetEl,
      ctx.auditClearBtn,
      loc.location.path,
      ctx.wording.format("auditLocked", {
        count: loc.expected_items.length,
        path: loc.location.path,
      }),
    );
    ctx.renderAudit();
  },
});

const MODE_HANDLERS: Record<
  StockScanMode,
  (ctx: ScannerContext, record: ScanWireResult) => Promise<void>
> = {
  audit: handleAuditScan,
  inspect: (ctx, record) => inspectAndShow(ctx, record.kind, record.id),
  putaway: handlePutawayScan,
  status: handleStatusScan,
};

const parseAmbiguousScan = parseConflict(WarehouseScanConflictSchema);

/** Resolve raw input via `/api/admin/warehouse/scan` and dispatch to the active mode. */
export const scanRawInput = async (
  ctx: ScannerContext,
  raw: string,
): Promise<void> => {
  const trimmed = raw.trim();
  if (trimmed === "") return;
  ctx.clearAmbiguous();
  // recursion-ignore: only an explicit retry repeats the scan
  const retry = () => scanRawInput(ctx, trimmed);
  const res = await sendTracked(
    ctx,
    () => requestJson(`${SCAN_API}?q=${encodeURIComponent(trimmed)}`),
    retry,
  );
  if (res === null) return;
  const conflict = parseAmbiguousScan(res);
  if (conflict !== null) {
    renderAmbiguousChoices(ctx.ambiguousEl, conflict.matches, ctx.wording);
    return;
  }
  const resolved = parseOkOrSayError(
    ctx,
    res,
    WarehouseScanResultSchema,
    retry,
  );
  if (resolved !== null) await MODE_HANDLERS[ctx.state.mode](ctx, resolved);
};

export const renderActiveAudit = (ctx: ScannerContext): void => {
  if (ctx.state.auditLocation === null) return;
  renderAuditPanel(
    ctx.panelEl,
    ctx.state.auditLocation.path,
    computeAuditDiff(ctx.state.auditExpected, ctx.state.auditScanned),
    ctx.wording,
  );
};

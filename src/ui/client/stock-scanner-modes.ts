// effects: pure
/// <reference lib="dom" />
/**
 * Mode-specific scan dispatch (`inspect`, `putaway`, `status`, `audit`) for
 * `/admin/stock/scanner`.
 */

import { pick } from "@std/collections/pick";
import { requireValue } from "#shared/required-value.ts";
import { isStockItemOnHand } from "#shared/stock/machines.ts";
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
  runMove,
  runTransition,
  type ScannerContext,
  type ScannerState,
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

export const activeAuditBin = (ctx: ScannerContext) =>
  requireValue(ctx.state.get().auditLocation, "No active audit location");

/** Report missing updates the expected list but does not count as a scan. */
export const updateAuditItem = (
  ctx: ScannerContext,
  item: InspectWireItem["item"],
  source: InspectWireItem | "move" | "missing",
): boolean => {
  const bin = activeAuditBin(ctx);
  const inBin = item.location_id === bin.id;
  const quantity =
    typeof source === "object" ? source.on_hand_quantity : item.quantity;
  const expected =
    inBin && isStockItemOnHand(item) && (quantity > 0 || item.quantity === 0);
  const path = typeof source === "object" ? source.location.path : null;
  const row: AuditWireItem = {
    ...pick(item, ["id", "location_id", "name", "revision", "sku", "status"]),
    location_path: path,
    quantity,
    total_quantity: item.quantity,
  };
  const update = (rows: AuditWireItem[], keep: boolean) => {
    const others = rows.filter((other) => other.id !== item.id);
    return keep ? [...others, row] : others;
  };
  const renamed = inBin && path !== null && path !== bin.path;
  if (renamed) ctx.auditTargetEl.textContent = path;
  ctx.state.patch(({ auditExpected, auditScanned }) => ({
    auditExpected: update(auditExpected, expected),
    auditLocation: renamed ? { ...bin, path } : bin,
    auditScanned:
      source === "missing" ? auditScanned : update(auditScanned, true),
  }));
  ctx.renderAudit();
  return expected;
};

const lockLocation = (
  ctx: ScannerContext,
  patch: Partial<ScannerState>,
  targetEl: HTMLElement,
  clearBtn: HTMLButtonElement,
  label: string,
  banner: string,
): void => {
  ctx.state.patch(patch);
  targetEl.textContent = label;
  clearBtn.classList.remove("hidden");
  ctx.state.get().cameraLoop?.resetLastCode();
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
  getTarget: (ctx) => ctx.state.get().putawayTarget,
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
        ctx.putawayTargetEl.textContent = `${target.path} (${formatCapacityLine(moved.location_capacity, ctx.wording)})`;
      },
    );
  },
  onLocation: (ctx, loc) =>
    lockLocation(
      ctx,
      { putawayTarget: { id: loc.location.id, path: loc.location.path } },
      ctx.putawayTargetEl,
      ctx.putawayClearBtn,
      `${loc.location.path} (${formatCapacityLine(loc.capacity, ctx.wording)})`,
      ctx.wording.format("putawayLocked", { path: loc.location.path }),
    ),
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
    event: ctx.eventSelect.value,
  });
};

const handleAuditScan = locationFirstMode({
  getTarget: (ctx) => ctx.state.get().auditLocation,
  needLocationWord: "auditNeedLocation",
  onItem: (ctx, _loc, data) => {
    const isExpected = updateAuditItem(ctx, data.item, data);
    ctx.say(
      isExpected
        ? ctx.wording.format("auditMatched", { sku: data.item.sku })
        : ctx.wording.format("auditUnexpected", {
            path: data.location.path,
            sku: data.item.sku,
          }),
      isExpected ? "success" : "warning",
    );
    return Promise.resolve();
  },
  onLocation: (ctx, loc) => {
    lockLocation(
      ctx,
      {
        auditExpected: [...loc.expected_items],
        auditLocation: loc.location,
        auditScanned: [],
      },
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

/** Resolve one code and dispatch to the active mode. */
export const scanRawInput = async (
  ctx: ScannerContext,
  code: string,
): Promise<void> => {
  const res = await sendTracked(
    ctx,
    `${SCAN_API}?q=${encodeURIComponent(code)}`,
    // recursion-ignore: only the operator can retry
    () => scanRawInput(ctx, code),
  );
  if (res === null) return;
  const conflict = parseAmbiguousScan(res);
  if (conflict !== null) {
    renderAmbiguousChoices(ctx.ambiguousEl, conflict.matches, ctx.wording);
    return;
  }
  const resolved = parseOkOrSayError(ctx, res, WarehouseScanResultSchema);
  if (resolved !== null) {
    await MODE_HANDLERS[ctx.state.get().mode](ctx, resolved);
  }
};

export const renderActiveAudit = (
  ctx: Pick<ScannerContext, "state" | "panelEl" | "wording">,
): void => {
  const { auditExpected, auditLocation, auditScanned } = ctx.state.get();
  if (auditLocation === null) return;
  renderAuditPanel(
    ctx.panelEl,
    auditLocation,
    computeAuditDiff(auditExpected, auditScanned),
    ctx.wording,
  );
};

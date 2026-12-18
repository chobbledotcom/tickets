// effects: pure
/// <reference lib="dom" />
/**
 * Browser entry point for `/admin/stock/scanner` (`/stock-scanner.js`).
 * Wires mode tabs, shared camera decoding (`qr-camera.ts`), manual/USB input,
 * and delegated dynamic buttons to `stock-scanner-modes.ts`.
 */

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import { recordCell } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  isStockItemOnHand,
  STOCK_ITEM_MACHINE,
} from "#shared/stock/machines.ts";
import {
  STOCK_SCAN_MODES,
  type StockScanMode,
  StockScanModeSchema,
  StockScannerWordsSchema,
  stockScannerWording,
} from "#shared/stock/scanner.ts";
import { parseJson } from "#shared/validation/parse.ts";
import {
  clickDelegate,
  metaCsrfToken,
  requiredAttribute,
  requiredById,
  requiredChild,
  setValue,
} from "#src/ui/client/dom.ts";
import { createRequestGate } from "#src/ui/client/lifecycle.ts";
import {
  bindCameraStart,
  startQrCamera,
  stopCameraStream,
} from "#src/ui/client/qr-camera.ts";
import {
  paintStatus,
  type StatusType,
} from "#src/ui/client/scanner-messages.ts";
import {
  itemCommandOf,
  runMove,
  runTransition,
  type ScannerContext,
  type ScannerState,
} from "#src/ui/client/stock-scanner-api.ts";
import {
  inspectAndShow,
  renderActiveAudit,
  scanRawInput,
  toAuditItem,
  upsertById,
} from "#src/ui/client/stock-scanner-modes.ts";
import {
  type AuditWireItem,
  actionButton,
} from "#src/ui/client/stock-scanner-view.ts";

const relabelBin = (
  list: readonly AuditWireItem[],
  locationId: number,
  path: string,
): AuditWireItem[] =>
  list.map((row) =>
    row.location_id === locationId ? { ...row, location_path: path } : row,
  );

const reconcileAuditMove = (
  ctx: ScannerContext,
  location: NonNullable<ScannerState["auditLocation"]>,
  updated: AuditWireItem,
): void => {
  const inBin = updated.location_id === location.id;
  const path = updated.location_path;
  const renamed = inBin && path !== location.path;
  const reconcile = (rows: AuditWireItem[]) =>
    upsertById(renamed ? relabelBin(rows, location.id, path) : rows, updated);
  ctx.state.patch(({ auditExpected, auditScanned }) => ({
    auditExpected: inBin ? reconcile(auditExpected) : auditExpected,
    auditLocation: renamed ? { ...location, path } : location,
    auditScanned: reconcile(auditScanned),
  }));
  if (renamed) ctx.auditTargetEl.textContent = path;
  ctx.renderAudit();
};

const lockButton = (btn: HTMLButtonElement, run: () => Promise<void>): void => {
  btn.disabled = true;
  void run().finally(() => {
    btn.disabled = false;
  });
};

const syncModeTabs = (
  modeTabs: readonly (readonly [StockScanMode, HTMLButtonElement])[],
  nextMode: StockScanMode,
): void => {
  for (const [mode, tab] of modeTabs) {
    const active = mode === nextMode;
    tab.setAttribute("aria-selected", active ? "true" : "false");
    tab.className = active ? "btn" : "btn outline";
  }
};

const readButtonCommand = (btn: HTMLButtonElement, idAttr: string) =>
  itemCommandOf({
    id: Number(requiredAttribute(btn, idAttr)),
    revision: Number(requiredAttribute(btn, "data-item-revision")),
    sku: requiredAttribute(btn, "data-item-sku"),
  });

const DELEGATED_BUTTON_SELECTOR = [
  "[data-scan-mode]",
  "[data-pick-scan]",
  "[data-scanner-retry]",
  "[data-inspect-item]",
  "[data-inspect-event]",
  "[data-audit-move]",
  "[data-audit-missing]",
].join(", ");

const wireDelegatedActions = (
  ctx: ScannerContext,
  setMode: (mode: StockScanMode) => void,
): void => {
  clickDelegate<HTMLButtonElement>(DELEGATED_BUTTON_SELECTOR, (btn) => {
    if (btn.hasAttribute("data-scan-mode")) {
      setMode(
        v.parse(StockScanModeSchema, requiredAttribute(btn, "data-scan-mode")),
      );
      return;
    }
    if (btn.hasAttribute("data-pick-scan")) {
      void scanRawInput(ctx, requiredAttribute(btn, "data-pick-scan"));
      return;
    }
    if (btn.hasAttribute("data-scanner-retry")) {
      void requireValue(
        ctx.state.get().pendingRetry,
        "retry button clicked without pending retry",
      )();
      return;
    }
    if (btn.hasAttribute("data-inspect-item")) {
      void inspectAndShow(
        ctx,
        "stock_item",
        Number(requiredAttribute(btn, "data-inspect-item")),
      );
      return;
    }
    if (btn.hasAttribute("data-inspect-event")) {
      const event = v.parse(
        STOCK_ITEM_MACHINE.EventSchema,
        requiredAttribute(btn, "data-inspect-event"),
      );
      const base = readButtonCommand(btn, "data-item-id");
      lockButton(btn, () =>
        runTransition(ctx, { ...base, event }, () => {
          void inspectAndShow(ctx, "stock_item", base.itemId);
        }),
      );
      return;
    }
    if (btn.hasAttribute("data-audit-move")) {
      const loc = requireValue(
        ctx.state.get().auditLocation,
        "audit move button clicked without active audit location",
      );
      const base = readButtonCommand(btn, "data-audit-move");
      lockButton(btn, () =>
        runMove(
          ctx,
          {
            ...base,
            includeAccessories: false,
            locationId: loc.id,
            locationPath: loc.path,
          },
          (moved) => {
            const updated = toAuditItem(moved.item, {
              id: moved.item.location_id,
              path: moved.current_location_path,
            });
            reconcileAuditMove(ctx, loc, updated);
          },
        ),
      );
      return;
    }
    const base = readButtonCommand(btn, "data-audit-missing");
    lockButton(btn, () =>
      runTransition(ctx, { ...base, event: "report_missing" }, (moved) => {
        const { revision, status } = moved.item;
        ctx.state.patch(({ auditExpected }) => ({
          auditExpected: isStockItemOnHand(moved.item)
            ? auditExpected.map((item) =>
                item.id === base.itemId ? { ...item, revision, status } : item,
              )
            : auditExpected.filter((item) => item.id !== base.itemId),
        }));
        ctx.renderAudit();
      }),
    );
  })();
};

/* jscpd:ignore-start -- static data, not code */
/** Each element of the page that the script reads, by the end of its id,
 *  with the tag that the template gives it. */
const SCANNER_DOM = {
  ambiguous: "div",
  "audit-bar": "div",
  "audit-clear": "button",
  "audit-target": "p",
  "camera-start": "button",
  "camera-stop": "button",
  event: "select",
  form: "form",
  "include-accessories": "input",
  input: "input",
  panel: "div",
  "putaway-bar": "div",
  "putaway-clear": "button",
  "putaway-target": "p",
  "retry-bar": "div",
  status: "div",
  "status-bar": "div",
  video: "video",
} as const;
/* jscpd:ignore-end */

type ScannerDom = {
  [Suffix in keyof typeof SCANNER_DOM]: HTMLElementTagNameMap[(typeof SCANNER_DOM)[Suffix]];
};

const readScannerDom = (): ScannerDom =>
  mapValues(SCANNER_DOM, (_tag, suffix) =>
    requiredById(`stock-scanner-${suffix}`),
  ) as ScannerDom;

/** Initialize `/admin/stock/scanner`. Exported for direct DOM tests. */
export const initStockScanner = (): void => {
  const root = document.getElementById("stock-scanner-root");
  if (root === null) return;

  const {
    ambiguous: ambiguousEl,
    "audit-bar": auditBar,
    "audit-clear": auditClearBtn,
    "audit-target": auditTargetEl,
    "camera-start": startBtn,
    "camera-stop": stopBtn,
    event: eventSelect,
    form,
    "include-accessories": includeAccessoriesEl,
    input,
    panel: panelEl,
    "putaway-bar": putawayBar,
    "putaway-clear": putawayClearBtn,
    "putaway-target": putawayTargetEl,
    "retry-bar": retryBar,
    status: statusEl,
    "status-bar": statusBar,
    video,
  } = readScannerDom();

  const wording = stockScannerWording(
    parseJson(StockScannerWordsSchema, requiredAttribute(root, "data-words")),
  );
  const state = recordCell<ScannerState>({
    auditExpected: [],
    auditLocation: null,
    auditScanned: [],
    cameraLoop: null,
    mode: "inspect",
    pendingRetry: null,
    putawayTarget: null,
  });
  const requestGate = createRequestGate();

  const say = (text: string, type: StatusType): void => {
    paintStatus(statusEl, "manual-checkin-status", text, type);
  };

  const ctx: ScannerContext = {
    ambiguousEl,
    auditClearBtn,
    auditTargetEl,
    canEdit: requiredAttribute(root, "data-can-edit") === "true",
    clearAmbiguous: () => {
      ambiguousEl.classList.add("hidden");
      ambiguousEl.replaceChildren();
    },
    clearRetry: () => {
      state.patch({ pendingRetry: null });
      retryBar.classList.add("hidden");
      retryBar.replaceChildren();
    },
    csrfToken: metaCsrfToken(),
    eventSelect,
    includeAccessoriesEl,
    isCurrent: requestGate.isCurrent,
    nextSeq: requestGate.next,
    offerInspect: (itemId) => {
      retryBar.replaceChildren(
        actionButton(
          wording.word("inspectItemAction"),
          { "data-inspect-item": String(itemId) },
          "btn outline",
        ),
      );
      retryBar.classList.remove("hidden");
    },
    offerRetry: (retry, banner) => {
      state.patch({ pendingRetry: retry });
      retryBar.replaceChildren(
        actionButton(
          wording.word("retryAction"),
          { "data-scanner-retry": "1" },
          "btn",
        ),
      );
      retryBar.classList.remove("hidden");
      say(wording.word(banner), "error");
    },
    panelEl,
    putawayClearBtn,
    putawayTargetEl,
    renderAudit: () => renderActiveAudit(ctx),
    say,
    state,
    wording,
  };

  const modeTabs = STOCK_SCAN_MODES.map(
    (mode) =>
      [
        mode,
        requiredChild<HTMLButtonElement>(root, `[data-scan-mode="${mode}"]`),
      ] as const,
  );

  const resetPending = (): void => {
    ctx.nextSeq();
    ctx.clearRetry();
    ctx.clearAmbiguous();
    state.get().cameraLoop?.resetLastCode();
  };

  const setMode = (nextMode: StockScanMode): void => {
    state.patch({ mode: nextMode });
    resetPending();
    syncModeTabs(modeTabs, nextMode);
    putawayBar.classList.toggle("hidden", nextMode !== "putaway");
    statusBar.classList.toggle("hidden", nextMode !== "status");
    auditBar.classList.toggle("hidden", nextMode !== "audit");
    if (nextMode === "audit") ctx.renderAudit();
    else panelEl.replaceChildren();
  };

  wireDelegatedActions(ctx, setMode);

  putawayClearBtn.addEventListener("click", () => {
    resetPending();
    state.patch({ putawayTarget: null });
    putawayTargetEl.textContent = wording.word("putawayNeedLocation");
    putawayClearBtn.classList.add("hidden");
  });

  auditClearBtn.addEventListener("click", () => {
    resetPending();
    state.patch({
      auditExpected: [],
      auditLocation: null,
      auditScanned: [],
    });
    auditTargetEl.textContent = wording.word("auditNeedLocation");
    auditClearBtn.classList.add("hidden");
    panelEl.replaceChildren();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const raw = input.value;
    setValue(input, "");
    void scanRawInput(ctx, raw);
  });

  const stopCamera = (): void => {
    state.get().cameraLoop?.stop();
    state.patch({ cameraLoop: null });
    stopCameraStream(video);
    video.classList.add("hidden");
    stopBtn.classList.add("hidden");
    startBtn.classList.remove("hidden");
  };

  stopBtn.addEventListener("click", () => {
    stopCamera();
    say(wording.word("cameraStopped"), "warning");
  });

  bindCameraStart(video, startBtn, {
    deniedText: wording.word("cameraDenied"),
    onPageHide: stopCamera,
    onStarted: () => {
      stopBtn.classList.remove("hidden");
      state.patch({
        cameraLoop: startQrCamera(video, {
          onCode: (code) => scanRawInput(ctx, code),
          onError: say.bind(null, wording.word("pageError"), "error"),
        }),
      });
    },
    say,
    scanningText: wording.word("cameraScanning"),
  });

  const initialQuery = requiredAttribute(root, "data-initial-query").trim();
  if (initialQuery !== "") void scanRawInput(ctx, initialQuery);
};

initStockScanner();

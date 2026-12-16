// effects: pure
/// <reference lib="dom" />
/**
 * Browser entry point for `/admin/stock/scanner` (`/stock-scanner.js`).
 * Wires mode tabs, shared camera decoding (`qr-camera.ts`), manual/USB input,
 * and delegated dynamic buttons to `stock-scanner-modes.ts`.
 */

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import { parseJsonOrNull } from "#shared/read-json.ts";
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
import {
  clickDelegate,
  requiredAttribute,
  requiredById,
  requiredChild,
} from "#src/ui/client/dom.ts";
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

const lockButton = (btn: HTMLButtonElement, run: () => Promise<void>): void => {
  // single-assignment-ignore: prevent double-click from minting a second key
  btn.disabled = true;
  void run().finally(() => {
    // single-assignment-ignore: re-enable action button after write settles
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
    // single-assignment-ignore: toggle tab active class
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
        ctx.state.pendingRetry,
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
        ctx.state.auditLocation,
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
            if (moved.item.location_id === loc.id) {
              if (loc.path !== updated.location_path) {
                // single-assignment-ignore: refresh the audit bin after a parent move
                ctx.state.auditLocation = {
                  ...loc,
                  path: updated.location_path,
                };
                // single-assignment-ignore: display the current audit bin
                ctx.auditTargetEl.textContent = updated.location_path;
                // single-assignment-ignore: refresh sibling paths in the moved bin only
                ctx.state.auditExpected = relabelBin(
                  ctx.state.auditExpected,
                  loc.id,
                  updated.location_path,
                );
                // single-assignment-ignore: refresh scanned rows in the moved bin only
                ctx.state.auditScanned = relabelBin(
                  ctx.state.auditScanned,
                  loc.id,
                  updated.location_path,
                );
              }
              // single-assignment-ignore: refresh audit expected list after move
              ctx.state.auditExpected = upsertById(
                ctx.state.auditExpected,
                updated,
              );
            }
            // single-assignment-ignore: reconcile audit scanned list after explicit move
            ctx.state.auditScanned = upsertById(
              ctx.state.auditScanned,
              updated,
            );
            ctx.renderAudit();
          },
        ),
      );
      return;
    }
    const base = readButtonCommand(btn, "data-audit-missing");
    lockButton(btn, () =>
      runTransition(ctx, { ...base, event: "report_missing" }, (moved) => {
        // single-assignment-ignore: keep items that returned on hand before replay
        ctx.state.auditExpected = isStockItemOnHand(moved.item)
          ? ctx.state.auditExpected.map((item) =>
              item.id === base.itemId
                ? {
                    ...item,
                    revision: moved.item.revision,
                    status: moved.item.status,
                  }
                : item,
            )
          : ctx.state.auditExpected.filter((item) => item.id !== base.itemId);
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
    v.parse(
      StockScannerWordsSchema,
      parseJsonOrNull(requiredAttribute(root, "data-words")),
    ),
  );
  const state: ScannerState = {
    auditExpected: [],
    auditLocation: null,
    auditScanned: [],
    cameraLoop: null,
    mode: "inspect",
    pendingRetry: null,
    putawayTarget: null,
    requestSeq: 0,
  };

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
      // single-assignment-ignore: clear pending retry action
      state.pendingRetry = null;
      retryBar.classList.add("hidden");
      retryBar.replaceChildren();
    },
    csrfToken: requiredChild<HTMLMetaElement>(
      document,
      'meta[name="csrf-token"]',
    ).content,
    eventSelect,
    includeAccessoriesEl,
    isCurrent: (seq) => seq === state.requestSeq,
    nextSeq: () => {
      // single-assignment-ignore: monotonic async race-guard counter
      state.requestSeq += 1;
      return state.requestSeq;
    },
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
      // single-assignment-ignore: store retry action with stable idempotency key
      state.pendingRetry = retry;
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
    state.cameraLoop?.resetLastCode();
  };

  const setMode = (nextMode: StockScanMode): void => {
    // single-assignment-ignore: active UI mode switch
    state.mode = nextMode;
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
    // single-assignment-ignore: clear locked putaway location
    state.putawayTarget = null;
    // single-assignment-ignore: reset putaway prompt text
    putawayTargetEl.textContent = wording.word("putawayNeedLocation");
    putawayClearBtn.classList.add("hidden");
  });

  auditClearBtn.addEventListener("click", () => {
    resetPending();
    // single-assignment-ignore: clear audit session state
    state.auditLocation = null;
    // single-assignment-ignore: clear audit session state
    state.auditExpected = [];
    // single-assignment-ignore: clear audit session state
    state.auditScanned = [];
    // single-assignment-ignore: reset audit prompt text
    auditTargetEl.textContent = wording.word("auditNeedLocation");
    auditClearBtn.classList.add("hidden");
    panelEl.replaceChildren();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const raw = input.value;
    // single-assignment-ignore: clear scan input for rapid USB scanning
    input.value = "";
    void scanRawInput(ctx, raw);
  });

  const stopCamera = (): void => {
    state.cameraLoop?.stop();
    // single-assignment-ignore: clear camera loop handle
    state.cameraLoop = null;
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
      // single-assignment-ignore: store active camera loop handle
      state.cameraLoop = startQrCamera(video, {
        onCode: (code) => scanRawInput(ctx, code),
      });
    },
    say,
    scanningText: wording.word("cameraScanning"),
  });

  const initialQuery = requiredAttribute(root, "data-initial-query").trim();
  if (initialQuery !== "") void scanRawInput(ctx, initialQuery);
};

initStockScanner();

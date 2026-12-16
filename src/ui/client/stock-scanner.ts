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
import { actionButton } from "#src/ui/client/stock-scanner-view.ts";

const syncModeTabs = (root: HTMLElement, nextMode: StockScanMode): void => {
  for (const mode of STOCK_SCAN_MODES) {
    const tab = requiredChild<HTMLButtonElement>(
      root,
      `[data-scan-mode="${mode}"]`,
    );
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

const wireDelegatedActions = (
  ctx: ScannerContext,
  setMode: (mode: StockScanMode) => void,
): void => {
  clickDelegate<HTMLButtonElement>("[data-scan-mode]", (btn) => {
    setMode(
      v.parse(StockScanModeSchema, requiredAttribute(btn, "data-scan-mode")),
    );
  })();

  clickDelegate<HTMLButtonElement>("[data-pick-scan]", (btn) => {
    void scanRawInput(ctx, requiredAttribute(btn, "data-pick-scan"));
  })();

  clickDelegate<HTMLButtonElement>("[data-scanner-retry]", () => {
    void requireValue(
      ctx.state.get().pendingRetry,
      "retry button clicked without pending retry",
    )();
  })();

  clickDelegate<HTMLButtonElement>("[data-inspect-event]", (btn) => {
    const event = requiredAttribute(btn, "data-inspect-event");
    const base = readButtonCommand(btn, "data-item-id");
    void runTransition(ctx, { ...base, event }, () => {
      void inspectAndShow(ctx, "stock_item", base.itemId);
    });
  })();

  clickDelegate<HTMLButtonElement>("[data-audit-move]", (btn) => {
    const loc = requireValue(
      ctx.state.get().auditLocation,
      "audit move button clicked without active audit location",
    );
    const base = readButtonCommand(btn, "data-audit-move");
    void runMove(
      ctx,
      {
        ...base,
        allowOverload: false,
        includeAccessories: false,
        locationId: loc.id,
        locationPath: loc.path,
      },
      (moved) => {
        const updated = toAuditItem(moved.item, loc);
        ctx.state.patch((current) => ({
          auditExpected: upsertById(current.auditExpected, updated),
          auditScanned: upsertById(current.auditScanned, updated),
        }));
        ctx.renderAudit();
      },
    );
  })();

  clickDelegate<HTMLButtonElement>("[data-audit-missing]", (btn) => {
    const base = readButtonCommand(btn, "data-audit-missing");
    void runTransition(ctx, { ...base, event: "report_missing" }, () => {
      ctx.state.patch((current) => ({
        auditExpected: current.auditExpected.filter(
          (item) => item.id !== base.itemId,
        ),
      }));
      ctx.renderAudit();
    });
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
    offerRetry: (retry) => {
      state.patch({ pendingRetry: retry });
      retryBar.replaceChildren(
        actionButton(
          wording.word("retryAction"),
          { "data-scanner-retry": "1" },
          "btn",
        ),
      );
      retryBar.classList.remove("hidden");
      say(wording.word("networkError"), "error");
    },
    panelEl,
    putawayClearBtn,
    putawayTargetEl,
    renderAudit: () => renderActiveAudit(ctx),
    say,
    state,
    wording,
  };

  const setMode = (nextMode: StockScanMode): void => {
    state.patch({ mode: nextMode });
    ctx.nextSeq();
    ctx.clearRetry();
    ctx.clearAmbiguous();
    state.get().cameraLoop?.resetLastCode();
    syncModeTabs(root, nextMode);
    putawayBar.classList.toggle("hidden", nextMode !== "putaway");
    statusBar.classList.toggle("hidden", nextMode !== "status");
    auditBar.classList.toggle("hidden", nextMode !== "audit");
    if (nextMode === "audit") ctx.renderAudit();
    else panelEl.replaceChildren();
  };

  wireDelegatedActions(ctx, setMode);

  putawayClearBtn.addEventListener("click", () => {
    state.patch({ putawayTarget: null });
    putawayTargetEl.textContent = wording.word("putawayNeedLocation");
    putawayClearBtn.classList.add("hidden");
    state.get().cameraLoop?.resetLastCode();
  });

  auditClearBtn.addEventListener("click", () => {
    state.patch({
      auditExpected: [],
      auditLocation: null,
      auditScanned: [],
    });
    auditTargetEl.textContent = wording.word("auditNeedLocation");
    auditClearBtn.classList.add("hidden");
    panelEl.replaceChildren();
    state.get().cameraLoop?.resetLastCode();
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
          onError: () => say(wording.word("pageError"), "error"),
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

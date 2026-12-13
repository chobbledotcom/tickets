// effects: pure
/// <reference lib="dom" />
/**
 * Browser entry point for `/admin/stock/scanner` (`/stock-scanner.js`).
 * Wires mode tabs, shared camera decoding (`qr-camera.ts`), manual/USB input,
 * and delegated dynamic buttons to `stock-scanner-modes.ts`.
 */

import * as v from "valibot";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  STOCK_ITEM_MACHINE,
  StockItemStatusSchema,
} from "#shared/stock/machines.ts";
import {
  STOCK_SCAN_MODES,
  type StockScanMode,
  StockScanModeSchema,
  StockScannerWordsSchema,
  stockScannerWording,
} from "#shared/stock/scanner.ts";
import { stringFields } from "#shared/validation/string.ts";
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

const syncModeTabs = (root: HTMLElement, nextMode: StockScanMode): void => {
  for (const mode of STOCK_SCAN_MODES) {
    const tab = requiredChild<HTMLButtonElement>(
      root,
      `[data-scan-mode="${mode}"]`,
    );
    const active = mode === nextMode;
    tab.setAttribute("aria-selected", active ? "true" : "false");
    // single-assignment-ignore: toggle tab active class
    tab.className = active ? "btn" : "btn outline";
  }
};

const parseLabelMap = <const Key extends string>(
  keys: readonly Key[],
  raw: string,
): Record<Key, string> =>
  v.parse(v.object(stringFields(...keys)), parseJsonOrNull(raw));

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
      ctx.state.pendingRetry,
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
      ctx.state.auditLocation,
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
        // single-assignment-ignore: reconcile audit expected list after explicit move
        ctx.state.auditExpected = upsertById(ctx.state.auditExpected, updated);
        // single-assignment-ignore: reconcile audit scanned list after explicit move
        ctx.state.auditScanned = upsertById(ctx.state.auditScanned, updated);
        ctx.renderAudit();
      },
    );
  })();

  clickDelegate<HTMLButtonElement>("[data-audit-missing]", (btn) => {
    const base = readButtonCommand(btn, "data-audit-missing");
    void runTransition(ctx, { ...base, event: "report_missing" }, () => {
      // single-assignment-ignore: remove missing item from expected audit list
      ctx.state.auditExpected = ctx.state.auditExpected.filter(
        (item) => item.id !== base.itemId,
      );
      ctx.renderAudit();
    });
  })();
};

/* jscpd:ignore-start -- a list of strings, not code */
const SCANNER_DOM_SUFFIXES = [
  "video",
  "camera-start",
  "camera-stop",
  "form",
  "input",
  "putaway-bar",
  "putaway-target",
  "putaway-clear",
  "include-accessories",
  "status-bar",
  "event",
  "audit-bar",
  "audit-target",
  "audit-clear",
  "status",
  "retry-bar",
  "ambiguous",
  "panel",
] as const;
/* jscpd:ignore-end */

const readScannerDom = () =>
  SCANNER_DOM_SUFFIXES.map((suffix) =>
    requiredById(`stock-scanner-${suffix}`),
  ) as [
    HTMLVideoElement,
    HTMLButtonElement,
    HTMLButtonElement,
    HTMLFormElement,
    HTMLInputElement,
    HTMLElement,
    HTMLElement,
    HTMLButtonElement,
    HTMLInputElement,
    HTMLElement,
    HTMLSelectElement,
    HTMLElement,
    HTMLElement,
    HTMLButtonElement,
    HTMLElement,
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];

/** Initialize `/admin/stock/scanner`. Exported for direct DOM tests. */
export const initStockScanner = (): void => {
  const root = document.getElementById("stock-scanner-root");
  if (root === null) return;

  const [
    video,
    startBtn,
    stopBtn,
    form,
    input,
    putawayBar,
    putawayTargetEl,
    putawayClearBtn,
    includeAccessoriesEl,
    statusBar,
    eventSelect,
    auditBar,
    auditTargetEl,
    auditClearBtn,
    statusEl,
    retryBar,
    ambiguousEl,
    panelEl,
  ] = readScannerDom();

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
    eventLabels: parseLabelMap(
      STOCK_ITEM_MACHINE.EventSchema.options,
      requiredAttribute(root, "data-event-labels"),
    ),
    eventSelect,
    includeAccessoriesEl,
    isCurrent: (seq) => seq === state.requestSeq,
    nextSeq: () => {
      // single-assignment-ignore: monotonic async race-guard counter
      state.requestSeq += 1;
      return state.requestSeq;
    },
    offerRetry: (retry) => {
      // single-assignment-ignore: store retry action with stable idempotency key
      state.pendingRetry = retry;
      const btn = document.createElement("button");
      // single-assignment-ignore: fresh DOM button setup
      btn.type = "button";
      // single-assignment-ignore: fresh DOM button setup
      btn.className = "btn";
      // single-assignment-ignore: fresh DOM button setup
      btn.textContent = wording.word("retryAction");
      btn.setAttribute("data-scanner-retry", "1");
      retryBar.replaceChildren(btn);
      retryBar.classList.remove("hidden");
      say(wording.word("networkError"), "error");
    },
    panelEl,
    putawayClearBtn,
    putawayTargetEl,
    renderAudit: () => renderActiveAudit(ctx),
    say,
    state,
    statusLabels: parseLabelMap(
      StockItemStatusSchema.options,
      requiredAttribute(root, "data-status-labels"),
    ),
    wording,
  };

  const setMode = (nextMode: StockScanMode): void => {
    // single-assignment-ignore: active UI mode switch
    state.mode = nextMode;
    ctx.nextSeq();
    ctx.clearRetry();
    ctx.clearAmbiguous();
    state.cameraLoop?.resetLastCode();
    syncModeTabs(root, nextMode);
    putawayBar.classList.toggle("hidden", nextMode !== "putaway");
    statusBar.classList.toggle("hidden", nextMode !== "status");
    auditBar.classList.toggle("hidden", nextMode !== "audit");
    if (nextMode === "audit") ctx.renderAudit();
    else panelEl.replaceChildren();
  };

  wireDelegatedActions(ctx, setMode);

  putawayClearBtn.addEventListener("click", () => {
    // single-assignment-ignore: clear locked putaway location
    state.putawayTarget = null;
    // single-assignment-ignore: reset putaway prompt text
    putawayTargetEl.textContent = wording.word("putawayNeedLocation");
    putawayClearBtn.classList.add("hidden");
    state.cameraLoop?.resetLastCode();
  });

  auditClearBtn.addEventListener("click", () => {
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
    state.cameraLoop?.resetLastCode();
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
        onError: () => say(wording.word("pageError"), "error"),
      });
    },
    say,
    scanningText: wording.word("cameraScanning"),
  });

  const initialQuery = requiredAttribute(root, "data-initial-query").trim();
  if (initialQuery !== "") void scanRawInput(ctx, initialQuery);
};

initStockScanner();

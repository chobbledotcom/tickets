// effects: pure
/// <reference lib="dom" />
/**
 * Browser entry point for `/admin/stock/scanner` (`/stock-scanner.js`).
 * Wires mode tabs, shared camera decoding (`qr-camera.ts`), manual/USB input,
 * and delegated dynamic buttons to `stock-scanner-modes.ts`.
 */

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import { recordCell, stateCell } from "#shared/fp-cells.ts";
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
  setButtonBusy,
  setValue,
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

type ScannerPage = Omit<ScannerContext, "isCurrent" | "offerRetry">;
type ActionSource = HTMLButtonElement | string;
type ScannerAction = (ctx: ScannerContext) => Promise<void>;

/** One scan or button owns the page until it ends or another action replaces it. */
const scannerActions = (
  page: ScannerPage,
  retryBar: HTMLElement,
  status: HTMLElement,
) => {
  const active = stateCell<{ source: ActionSource } | null>(null);
  const pendingRetry = stateCell<(() => Promise<void>) | null>(null);
  const release = () => {
    const source = active.get()?.source;
    if (typeof source === "object") setButtonBusy(source, false);
    active.write(null);
  };
  const clearRetry = () => {
    pendingRetry.write(null);
    retryBar.replaceChildren();
    retryBar.classList.add("hidden");
    status.replaceChildren();
    status.classList.add("hidden");
  };
  const reset = () => {
    release();
    clearRetry();
    page.ambiguousEl.classList.add("hidden");
    page.ambiguousEl.replaceChildren();
  };
  const start = async (source: ActionSource, run: ScannerAction) => {
    if (active.get()?.source === source) return;
    reset();
    const action = active.write({ source });
    if (typeof source !== "string") setButtonBusy(source, true);
    const isCurrent = () => active.get() === action;
    const attempt = async (step: () => Promise<void>) => {
      await step();
      if (isCurrent() && pendingRetry.get() === null) release();
    };
    const offerRetry: ScannerContext["offerRetry"] = (step, reason) => {
      pendingRetry.write(() => attempt(step));
      retryBar.replaceChildren(
        actionButton(
          page.wording.word("retryAction"),
          { "data-scanner-retry": "1" },
          "btn",
        ),
      );
      retryBar.classList.remove("hidden");
      page.say(page.wording.word(reason), "error");
    };
    await attempt(() => run({ ...page, isCurrent, offerRetry }));
  };
  clickDelegate<HTMLButtonElement>("[data-scanner-retry]", () => {
    const retry = requireValue(
      pendingRetry.get(),
      "The scanner has no action to retry.",
    );
    clearRetry();
    void retry();
  })();
  const scan = async (raw: string) => {
    const code = raw.trim();
    if (code !== "") await start(code, (ctx) => scanRawInput(ctx, code));
  };
  const onWrite = (
    selector: string,
    run: (ctx: ScannerContext, button: HTMLButtonElement) => Promise<void>,
  ) =>
    clickDelegate<HTMLButtonElement>(selector, (button) => {
      void start(button, (ctx) => run(ctx, button));
    })();
  return { onWrite, reset, scan };
};

const wireDelegatedActions = (
  { onWrite, scan }: ReturnType<typeof scannerActions>,
  setMode: (mode: StockScanMode) => void,
): void => {
  clickDelegate<HTMLButtonElement>("[data-scan-mode]", (btn) => {
    setMode(
      v.parse(StockScanModeSchema, requiredAttribute(btn, "data-scan-mode")),
    );
  })();

  clickDelegate<HTMLButtonElement>("[data-pick-scan]", (btn) => {
    void scan(requiredAttribute(btn, "data-pick-scan"));
  })();

  onWrite("[data-inspect-event]", (ctx, btn) => {
    const event = requiredAttribute(btn, "data-inspect-event");
    const base = readButtonCommand(btn, "data-item-id");
    return runTransition(ctx, { ...base, event }, () =>
      inspectAndShow(ctx, "stock_item", base.itemId),
    );
  });

  onWrite("[data-audit-move]", (ctx, btn) => {
    const loc = requireValue(
      ctx.state.get().auditLocation,
      "audit move button clicked without active audit location",
    );
    const base = readButtonCommand(btn, "data-audit-move");
    return runMove(
      ctx,
      {
        ...base,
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
  });

  onWrite("[data-audit-missing]", (ctx, btn) => {
    const base = readButtonCommand(btn, "data-audit-missing");
    return runTransition(ctx, { ...base, event: "report_missing" }, () => {
      ctx.state.patch((current) => ({
        auditExpected: current.auditExpected.filter(
          (item) => item.id !== base.itemId,
        ),
      }));
      ctx.renderAudit();
    });
  });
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
    putawayTarget: null,
  });

  const say = (text: string, type: StatusType): void => {
    paintStatus(statusEl, "manual-checkin-status", text, type);
  };

  const page: ScannerPage = {
    ambiguousEl,
    auditClearBtn,
    auditTargetEl,
    canEdit: requiredAttribute(root, "data-can-edit") === "true",
    csrfToken: metaCsrfToken(),
    eventSelect,
    includeAccessoriesEl,
    panelEl,
    putawayClearBtn,
    putawayTargetEl,
    renderAudit: () => renderActiveAudit(page),
    say,
    state,
    wording,
  };

  const actions = scannerActions(page, retryBar, statusEl);
  const resetPending = () => {
    actions.reset();
    state.get().cameraLoop?.resetLastCode();
  };

  const setMode = (nextMode: StockScanMode): void => {
    state.patch({ mode: nextMode });
    resetPending();
    syncModeTabs(root, nextMode);
    putawayBar.classList.toggle("hidden", nextMode !== "putaway");
    statusBar.classList.toggle("hidden", nextMode !== "status");
    auditBar.classList.toggle("hidden", nextMode !== "audit");
    if (nextMode === "audit") page.renderAudit();
    else panelEl.replaceChildren();
  };

  wireDelegatedActions(actions, setMode);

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
    void actions.scan(raw);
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
          onCode: actions.scan,
          onError: say.bind(null, wording.word("pageError"), "error"),
        }),
      });
    },
    say,
    scanningText: wording.word("cameraScanning"),
  });

  const initialQuery = requiredAttribute(root, "data-initial-query").trim();
  if (initialQuery !== "") void actions.scan(initialQuery);
};

initStockScanner();

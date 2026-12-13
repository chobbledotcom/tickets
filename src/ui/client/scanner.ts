// effects: pure
/// <reference lib="dom" />
// Browser-only code - bundled with jsQR by scripts/build-static-assets.ts
import * as v from "valibot";
import {
  ScannerWordsSchema,
  type Wording,
  wordingOf,
} from "#shared/scanner-words.ts";
import { initManualCheckin } from "#src/ui/client/admin/manual-checkin.ts";
import { showConfirm } from "#src/ui/client/confirm-dialog.ts";
import {
  requiredAttribute,
  requiredById,
  requiredChild,
} from "#src/ui/client/dom.ts";
import { bindCameraStart, startQrCamera } from "#src/ui/client/qr-camera.ts";
import {
  CAMERA_ASKS,
  type Given,
  QUEUE_ASKS,
  type Settled,
  settleScan,
} from "#src/ui/client/scan-asks.ts";
import {
  browserDialogs,
  failLoudly,
  postScanBody,
  sayAnswer,
  settleLiveScan,
} from "#src/ui/client/scan-flow.ts";
import { type Say, showStatus } from "#src/ui/client/scanner-messages.ts";
import {
  isSyncing,
  offlineModeActive,
  type QueuedCheckIn,
  UnreadableQueueError,
} from "#src/ui/client/scanner-offline.ts";
import {
  initOfflineScanner,
  offlinePeople,
  offlineScan,
  type QueuePanel,
} from "#src/ui/client/scanner-offline-ui.ts";

const CHECKIN_PATH = /^\/checkin\/([^/]+)$/;
const RAW_TOKEN = /^[A-Za-z0-9_-]{8,}$/;

/** The ticket token a QR code holds: the token in a check-in URL, or a raw
 * token. Null for any other code. */
const extractToken = (data: string): string | null => {
  if (!URL.canParse(data)) return RAW_TOKEN.test(data) ? data : null;
  return new URL(data).pathname.match(CHECKIN_PATH)?.[1] ?? null;
};

/** Post one live scan with every answer the door gave so far. */
const postScan = (
  scanPath: string,
  token: string,
  csrfToken: string,
  given: Given,
) => postScanBody(scanPath, csrfToken, { ...given, token });

/** Scan one token and settle it with the door. A wrong listing asks to
 * widen the door, an ID check confirms the person, and a quantity ask
 * picks how many places this scan admits. */
const admitScan = async (
  scanPath: string,
  token: string,
  csrfToken: string,
  say: Say,
  wording: Wording,
): Promise<Settled> =>
  settleLiveScan(
    (given) => postScan(scanPath, token, csrfToken, given),
    CAMERA_ASKS,
    { say, wording },
  );

/** What the camera loop needs from the page. */
type CameraPage = {
  csrfToken: string;
  reportFailure: (error: unknown) => void;
  /** The offline side's queue, or null when it did not start. */
  panel: QueuePanel | null;
  say: Say;
  scanPath: string;
  wording: Wording;
};

/** Settle one decoded token: the offline queue takes it while offline mode
 * settles the door, and a running sync holds it. The held scan gets words,
 * or the silence reads as an admission. */
const settleToken = (page: CameraPage, token: string): Promise<unknown> => {
  if (isSyncing()) {
    page.say(page.wording.word("syncHolds"), "warning");
    return Promise.resolve();
  }
  return page.panel !== null && offlineModeActive(page.scanPath)
    ? offlineScan(
        { panel: page.panel, scanPath: page.scanPath, wording: page.wording },
        token,
        page.say,
      )
    : admitScan(page.scanPath, token, page.csrfToken, page.say, page.wording);
};

/** The camera loop: decode a frame, settle a new token, and wait. A token
 * scanned again within the fade window is the same scan. */
const startScanner = (video: HTMLVideoElement, page: CameraPage): void => {
  startQrCamera(video, {
    extract: extractToken,
    onCode: (token) => settleToken(page, token),
    onError: page.reportFailure,
    onInvalid: () => page.say(page.wording.word("invalidQr"), "error"),
  });
};

/** Start the page's offline side, or answer null after `sayUnreadable`
 * when the device's stored queue is in a shape this page cannot read. The
 * queue then stays as it is for a build that can read it, and the page
 * scans online. Any other fault still stops the page. */
const offlinePanelOrNull = (
  start: () => QueuePanel,
  sayUnreadable: () => void,
): QueuePanel | null => {
  try {
    return start();
  } catch (error) {
    if (!(error instanceof UnreadableQueueError)) throw error;
    sayUnreadable();
    return null;
  }
};

/** Wire one scanner page. The page always renders every element below. */
const init = (): void => {
  const container = requiredById<HTMLElement>("scanner-container");
  const video = requiredById<HTMLVideoElement>("scanner-video");
  const statusEl = requiredById<HTMLElement>("scanner-status");
  const startBtn = requiredById<HTMLElement>("scanner-start");
  const csrfToken = requiredChild<HTMLMetaElement>(
    document,
    'meta[name="csrf-token"]',
  ).content;
  const scanPath = requiredAttribute(container, "data-scan-path");
  const wording = wordingOf(
    v.parse(
      ScannerWordsSchema,
      JSON.parse(requiredAttribute(container, "data-words")),
    ),
  );
  const say: Say = (text, type) => showStatus(statusEl, text, type);
  const reportFailure = failLoudly(wording, say);
  // A fault thrown in any listener on this page reaches the door too.
  window.addEventListener("error", (event) => reportFailure(event.error));
  window.addEventListener("unhandledrejection", (event) =>
    reportFailure(event.reason),
  );

  /** Settle one queued check-in. Its delivery names the ticket digest it
   * stored, the id this one check-in answers by, and the people it admits.
   * The server answers once per delivery, so a resend repeats the first
   * send's admission. An ID check the door makes now rides the same
   * delivery. */
  const settleDelivery = async (item: QueuedCheckIn) => {
    const body = {
      operation_id: item.operationId,
      quantity: item.quantity,
      token_hash: item.tokenHash,
    };
    const settled = await settleScan(
      (given) => postScanBody(item.scanPath, csrfToken, { ...body, ...given }),
      QUEUE_ASKS,
      { dialogs: browserDialogs, say, wording },
    );
    return settled.answer;
  };

  const panel = offlinePanelOrNull(
    () => initOfflineScanner({ say, scanPath, settleDelivery, wording }),
    () => say(wording.word("offlineQueueUnreadable"), "error"),
  );
  initManualCheckin({
    csrfToken,
    offline:
      panel === null ? null : offlinePeople({ panel, scanPath, wording }),
    scanPath,
    searchPath: requiredAttribute(container, "data-scan-search-path"),
    wording,
  });

  bindCameraStart(video, startBtn, {
    deniedText: wording.word("cameraDenied"),
    onStarted: () => {
      startScanner(video, {
        csrfToken,
        panel,
        reportFailure,
        say,
        scanPath,
        wording,
      });
    },
    say,
    scanningText: wording.word("scanning"),
  });
};

// The page's only script tag is type="module", so the document is parsed
// when this runs, and init can start at once.
init();

// The tail that makes this a module bundle. The served script tag is
// type="module". The direct test drives these exports through the built
// bundle.
export { admitScan, extractToken, sayAnswer, showConfirm, showStatus };

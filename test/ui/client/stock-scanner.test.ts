/// <reference lib="dom" />

import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import {
  CAP,
  drain,
  ITEM_INSPECT,
  LOC_INSPECT,
  makeQrImage,
  OVERFLOW_OUT_INSPECT,
  PARTIAL_BLOCKED_INSPECT,
  pageHtml,
  routeFetch,
  SCAN_B2,
  SCAN_EXTRA,
  SCAN_OVERFLOW,
  SCAN_PARTIAL,
  SCAN_SPK,
  stubScannerCamera,
  submitCode,
  TRANSITION_RESPONSE,
} from "#test/ui/client/stock-scanner-fixtures.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import {
  createDomInstaller,
  type DomInstaller,
} from "#test-utils/happy-dom.ts";

describe("ui > client > stock-scanner", () => {
  const dom: DomInstaller = createDomInstaller(["Element"]);
  afterEach(() => dom.cleanup());

  it("covers inspect (item & location), ambiguity picker, quick status button, and initial ?q= auto-scan", async () => {
    dom.installDom(pageHtml("SPK-1"));
    using _fetch = stubFetch(
      routeFetch([
        ["/warehouse/scan?q=SPK-1", () => Response.json(SCAN_SPK)],
        ["/warehouse/scan?q=PART-1", () => Response.json(SCAN_PARTIAL)],
        ["/warehouse/scan?q=OVF-1", () => Response.json(SCAN_OVERFLOW)],
        [
          "/warehouse/scan?q=AMBIG",
          () =>
            Response.json(
              { error: "Matches both", matches: [SCAN_B2, SCAN_SPK] },
              { status: 409 },
            ),
        ],
        [
          "/warehouse/scan?q=whl%3A2234567890123456789012",
          () => Response.json(SCAN_B2),
        ],
        [
          "/warehouse/inspect?kind=stock_item&id=10",
          () => Response.json(ITEM_INSPECT()),
        ],
        [
          "/warehouse/inspect?kind=stock_item&id=20",
          () => Response.json(PARTIAL_BLOCKED_INSPECT()),
        ],
        [
          "/warehouse/inspect?kind=stock_item&id=21",
          () => Response.json(OVERFLOW_OUT_INSPECT()),
        ],
        [
          "/warehouse/inspect?kind=stock_location&id=2",
          () => Response.json(LOC_INSPECT(2, "B2")),
        ],
        [
          "/stock-items/10/transition",
          () => Response.json(TRANSITION_RESPONSE(false)),
        ],
      ]),
    );

    const mod = await import("#src/ui/client/stock-scanner.ts");
    await drain();
    const panel = document.getElementById("stock-scanner-panel")!;
    expect(panel.textContent).toContain("SPK-1 — Speaker");
    expect(panel.textContent).toContain("Colour: Black");
    expect(panel.textContent).toContain("CAB-1 [Available]");

    panel
      .querySelector<HTMLButtonElement>('[data-inspect-event="check_out"]')!
      .click();
    await drain();
    expect(
      document.getElementById("stock-scanner-status")!.textContent,
    ).toContain("statusUpdated:SPK-1,Checked out");

    await submitCode("PART-1");
    expect(panel.textContent).toContain("partialMove:2,3");
    expect(panel.textContent).toContain("CAB-1Missing");
    expect(panel.textContent).toContain("XLR-1kitShort:2,4,2");

    await submitCode("OVF-1");
    expect(panel.textContent).toContain("noneHere");
    expect(panel.textContent).toContain("kitOverflow");

    await submitCode("AMBIG");
    document
      .querySelector<HTMLButtonElement>(
        '[data-pick-scan="whl:2234567890123456789012"]',
      )!
      .click();
    await drain();
    expect(panel.textContent).toContain("B2 — Bin B2");

    await submitCode("MISSING");
    expect(document.getElementById("stock-scanner-status")!.textContent).toBe(
      "Not found",
    );

    dom.installDom("<div></div>");
    mod.initStockScanner();
  });

  it("handles putaway overload confirmation (reusing idempotency key), network retry, status mode, audit reconciliation, and camera lifecycle", async () => {
    dom.installDom(pageHtml("", false));
    const mod = await import("#src/ui/client/stock-scanner.ts");
    const moveKeys: string[] = [];
    const mockState = { failNextScan: true, moveAttempt: 0 };

    const handleMove = (init?: RequestInit): Response => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        idempotency_key: string;
      };
      // single-assignment-ignore: records sent idempotency keys for test assertion
      moveKeys.push(body.idempotency_key);
      // single-assignment-ignore: tracks attempt number for overload mock
      mockState.moveAttempt += 1;
      if (mockState.moveAttempt === 1) {
        return Response.json(
          {
            code: "location_overloaded",
            error: "Over limit",
            overload: {
              location_id: 2,
              location_path: "B2",
              max_volume_cm3: 500,
              max_weight_g: 1000,
              projected_volume_cm3: 600,
              projected_weight_g: 1200,
            },
          },
          { status: 409 },
        );
      }
      return Response.json({
        item: { ...ITEM_INSPECT().item, location_id: 2, revision: 3 },
        location_capacity: CAP(true, 1000),
        moved_accessories:
          mockState.moveAttempt > 2
            ? []
            : [{ id: 9, name: "Cable", revision: 2, sku: "CAB-1" }],
        ...(mockState.moveAttempt > 2
          ? {}
          : { partial_moves: [{ count: 2, out: 3, sku: "CAB-1" }] }),
        replayed: mockState.moveAttempt > 2,
        skipped_accessories:
          mockState.moveAttempt > 2
            ? []
            : [{ id: 8, name: "Bag", reason: "not_movable", sku: "BAG-1" }],
      });
    };

    const extraInspect = ITEM_INSPECT({
      item: {
        ...ITEM_INSPECT().item,
        id: 99,
        location_id: 5,
        name: "Extra",
        sku: "EXTRA-1",
        weight_g: null,
      },
      location: { id: 5, name: "Bin C5", path: "C5", status: "active" },
    });

    using _fetch = stubFetch(
      routeFetch(
        [
          [
            "/warehouse/scan?q=RETRY",
            () => {
              if (mockState.failNextScan) {
                // single-assignment-ignore: flips one-shot network failure mock
                mockState.failNextScan = false;
                return Promise.reject(new TypeError("offline"));
              }
              return Response.json(SCAN_B2);
            },
          ],
          ["/warehouse/scan?q=SPK-1", () => Response.json(SCAN_SPK)],
          ["/warehouse/scan?q=EXTRA-1", () => Response.json(SCAN_EXTRA)],
          [
            "/warehouse/inspect?kind=stock_location&id=2",
            () => Response.json(LOC_INSPECT(2, "B2")),
          ],
          [
            "/warehouse/inspect?kind=stock_item&id=10",
            () => Response.json(ITEM_INSPECT()),
          ],
          [
            "/warehouse/inspect?kind=stock_item&id=99",
            () => Response.json(extraInspect),
          ],
          ["/move", handleMove],
          ["/transition", () => Response.json(TRANSITION_RESPONSE(true))],
        ],
        () => Response.json({ error: "boom" }, { status: 500 }),
      ),
    );

    mod.initStockScanner();

    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="putaway"]')!
      .click();
    await submitCode("SPK-1");
    expect(document.getElementById("stock-scanner-status")!.textContent).toBe(
      "putawayNeedLocation",
    );

    await submitCode("RETRY");
    document.querySelector<HTMLButtonElement>("[data-scanner-retry]")!.click();
    await drain();
    expect(
      document.getElementById("stock-scanner-putaway-target")!.textContent,
    ).toContain("B2");

    const movePromise = submitCode("SPK-1");
    await drain();
    document.getElementById("scanner-confirm-yes")!.click();
    await movePromise;
    await drain();
    expect(moveKeys).toHaveLength(2);
    expect(moveKeys[0]).toBe(moveKeys[1]);
    expect(
      document.getElementById("stock-scanner-status")!.textContent,
    ).toContain("partialReceipt:2,3,CAB-1");
    expect(
      document.getElementById("stock-scanner-status")!.textContent,
    ).toContain("accessoriesMoved:1");
    expect(
      document.getElementById("stock-scanner-status")!.textContent,
    ).toContain("accessoriesSkipped:1 BAG-1: skip_not_movable");
    document.getElementById("stock-scanner-putaway-clear")!.click();

    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="status"]')!
      .click();
    await submitCode("RETRY");
    expect(document.getElementById("stock-scanner-status")!.textContent).toBe(
      "statusNeedItem",
    );
    await submitCode("SPK-1");
    expect(
      document.getElementById("stock-scanner-status")!.textContent,
    ).toContain("statusUpdatedReplayed:SPK-1,Checked out");

    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="audit"]')!
      .click();
    await submitCode("SPK-1");
    expect(document.getElementById("stock-scanner-status")!.textContent).toBe(
      "auditNeedLocation",
    );
    await submitCode("RETRY");
    await submitCode("SPK-1");
    await submitCode("EXTRA-1");
    document
      .querySelector<HTMLButtonElement>('[data-audit-move="99"]')!
      .click();
    await drain();
    document
      .querySelector<HTMLButtonElement>('[data-audit-missing="11"]')!
      .click();
    await drain();
    document.getElementById("stock-scanner-audit-clear")!.click();

    const startBtn = document.getElementById("stock-scanner-camera-start")!;
    const stopBtn = document.getElementById("stock-scanner-camera-stop")!;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(new Error("denied")) },
    });
    startBtn.click();
    await drain();
    expect(document.getElementById("stock-scanner-status")!.textContent).toBe(
      "cameraDenied",
    );

    const cam = stubScannerCamera(() => ({
      colorSpace: "srgb",
      data: new Uint8ClampedArray(16),
      height: 2,
      width: 2,
    }));
    startBtn.click();
    await drain();
    expect(document.getElementById("stock-scanner-status")!.textContent).toBe(
      "cameraScanning",
    );
    stopBtn.click();
    expect(cam.stoppedCount()).toBe(1);
    expect(document.getElementById("stock-scanner-status")!.textContent).toBe(
      "cameraStopped",
    );
  });

  it("handles empty scans, stale responses, retries across modes, overload cancel, non-overload errors, and live QR camera decode", async () => {
    dom.installDom(pageHtml("", false));
    const mod = await import("#src/ui/client/stock-scanner.ts");
    const flags = {
      failInspectItem: true,
      failInspectLoc: true,
      failMoveOnce: true,
      moveCase: "overload-cancel" as "closed" | "overload-cancel",
    };
    const slowScan = Promise.withResolvers<Response>();
    const bareItem = ITEM_INSPECT({
      accessories: [],
      allowed_events: [],
      attributes: [],
      item: { ...ITEM_INSPECT().item, weight_g: null },
    });
    const uncappedLoc = {
      ...LOC_INSPECT(2, "B2"),
      capacity: CAP(false, null, null),
    };

    using _fetch = stubFetch(
      routeFetch(
        [
          ["/warehouse/scan?q=SLOW", () => slowScan.promise],
          ["/warehouse/scan?q=BADJSON", () => Response.json({ bogus: true })],
          [
            "/warehouse/scan?q=NONERR",
            () => Response.json({ nope: 1 }, { status: 400 }),
          ],
          [
            "/warehouse/scan?q=SERVER500",
            () => new Response("", { status: 500 }),
          ],
          ["/warehouse/scan?q=SPK-1", () => Response.json(SCAN_SPK)],
          ["/warehouse/scan?q=B2", () => Response.json(SCAN_B2)],
          [
            "/warehouse/inspect?kind=stock_item&id=10",
            () => {
              if (flags.failInspectItem) {
                // single-assignment-ignore: toggle one-shot inspect error in test
                flags.failInspectItem = false;
                return new Response("", { status: 502 });
              }
              return Response.json(bareItem);
            },
          ],
          [
            "/warehouse/inspect?kind=stock_location&id=2",
            () => {
              if (flags.failInspectLoc) {
                // single-assignment-ignore: toggle one-shot location inspect error in test
                flags.failInspectLoc = false;
                return new Response("", { status: 502 });
              }
              return Response.json(uncappedLoc);
            },
          ],
          [
            "/move",
            () => {
              if (flags.failMoveOnce) {
                // single-assignment-ignore: toggle one-shot move network error in test
                flags.failMoveOnce = false;
                return new Response("", { status: 503 });
              }
              if (flags.moveCase === "overload-cancel") {
                return Response.json(
                  {
                    code: "location_overloaded",
                    error: "Over volume",
                    overload: {
                      location_id: 2,
                      location_path: "B2",
                      max_volume_cm3: 500,
                      max_weight_g: null,
                      projected_volume_cm3: 600,
                      projected_weight_g: 200,
                    },
                  },
                  { status: 409 },
                );
              }
              return Response.json(
                { error: "Location closed" },
                { status: 409 },
              );
            },
          ],
        ],
        () => Response.json({ error: "Not found" }, { status: 404 }),
      ),
    );

    mod.initStockScanner();
    const status = document.getElementById("stock-scanner-status")!;
    const panel = document.getElementById("stock-scanner-panel")!;

    await submitCode("   ");
    await submitCode("NONERR");
    expect(status.textContent).toBe("pageError");
    await submitCode("SERVER500");
    expect(status.textContent).toBe("networkError");

    // Stale in-flight scan is discarded once a newer scan runs.
    const slowPromise = submitCode("SLOW");
    await submitCode("SPK-1");
    slowScan.resolve(Response.json(SCAN_B2));
    await slowPromise;
    // First inspect failed (502); click retry to load bare item with canEdit=false.
    document.querySelector<HTMLButtonElement>("[data-scanner-retry]")!.click();
    await drain();
    expect(panel.textContent).toContain("SPK-1 — Speaker");
    expect(panel.querySelector("a")).toBeNull();

    // Putaway: first location inspect fails -> retry loads uncapped bin.
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="putaway"]')!
      .click();
    await submitCode("B2");
    document.querySelector<HTMLButtonElement>("[data-scanner-retry]")!.click();
    await drain();
    expect(
      document.getElementById("stock-scanner-putaway-target")!.textContent,
    ).toContain("B2");

    // Move: first fails (503) -> retry hits volume-only overload -> Cancel stops move.
    await submitCode("SPK-1");
    const retryMove = (async () => {
      document
        .querySelector<HTMLButtonElement>("[data-scanner-retry]")!
        .click();
      await drain();
      document.getElementById("scanner-confirm-no")!.click();
      await drain();
    })();
    await retryMove;

    // Non-overload 409 on move surfaces error banner.
    // single-assignment-ignore: switch mock move conflict to location_closed
    flags.moveCase = "closed";
    await submitCode("SPK-1");
    expect(status.textContent).toBe("Location closed");

    // Status mode: inspect failure triggers retry callback.
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="status"]')!
      .click();
    // single-assignment-ignore: trigger one-shot inspect failure in status mode
    flags.failInspectItem = true;
    await submitCode("SPK-1");
    expect(status.textContent).toBe("networkError");
    document.querySelector<HTMLButtonElement>("[data-scanner-retry]")!.click();
    await drain();

    // Active camera loop: resetLastCode across mode/clear + real QR decode + onError.
    const qrFrames = [makeQrImage("BADJSON"), makeQrImage("SPK-1")];
    const frameIdx = { n: 0 };
    const cam = stubScannerCamera(() => {
      const img = qrFrames[frameIdx.n] ?? {
        colorSpace: "srgb",
        data: new Uint8ClampedArray(16),
        height: 2,
        width: 2,
      };
      // single-assignment-ignore: advance synthetic camera frame sequence
      frameIdx.n += 1;
      return img;
    });
    document.getElementById("stock-scanner-camera-start")!.click();
    await drain();
    await new Promise((r) => setTimeout(r, 15));
    expect(status.textContent).toBe("pageError");
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="putaway"]')!
      .click();
    await submitCode("B2");
    document.getElementById("stock-scanner-putaway-clear")!.click();
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="audit"]')!
      .click();
    document.getElementById("stock-scanner-audit-clear")!.click();
    document.getElementById("stock-scanner-camera-stop")!.click();
    expect(cam.stoppedCount()).toBe(1);
  });
});

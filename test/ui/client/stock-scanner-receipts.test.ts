/// <reference lib="dom" />

import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import {
  CAP,
  drain,
  ITEM_INSPECT,
  LOC_INSPECT,
  pageHtml,
  routeFetch,
  SCAN_B2,
  SCAN_SPK,
  submitCode,
} from "#test/ui/client/stock-scanner-fixtures.ts";
import {
  baseScannerRoutes,
  RECORDED_MOVE_RESPONSE,
} from "#test/ui/client/stock-scanner-move-fixtures.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import {
  createDomInstaller,
  type DomInstaller,
} from "#test-utils/happy-dom.ts";

const extraAtC5Inspect = () =>
  ITEM_INSPECT({
    item: {
      ...ITEM_INSPECT().item,
      id: 99,
      location_id: 5,
      name: "Extra",
      sku: "EXTRA-1",
    },
    location: { id: 5, name: "Bin C5", path: "C5", status: "active" },
  });

const initScannerControls = (mod: { initStockScanner: () => void }) => {
  mod.initStockScanner();
  return {
    panel: document.getElementById("stock-scanner-panel")!,
    retryBar: document.getElementById("stock-scanner-retry-bar")!,
    status: document.getElementById("stock-scanner-status")!,
  };
};

describe("ui > client > stock-scanner move receipts", () => {
  const dom: DomInstaller = createDomInstaller(["Element"]);
  afterEach(() => dom.cleanup());

  it("shows the receipt and offers inspection when the same bin has a new path", async () => {
    dom.installDom(pageHtml("", true));
    // The scanner starts on import and needs the page first.
    const mod = await import("#src/ui/client/stock-scanner.ts");
    const current = ITEM_INSPECT({
      item: { ...ITEM_INSPECT().item, location_id: 2, revision: 3 },
      location: { id: 2, name: "Bin B2", path: "WEST/S/B2", status: "active" },
    });
    const locked = LOC_INSPECT();
    using _fetch = stubFetch(
      routeFetch([
        ["/warehouse/scan?q=B2", () => Response.json(SCAN_B2)],
        [
          "/warehouse/inspect?kind=stock_location&id=2",
          () =>
            Response.json({
              ...locked,
              expected_items: [],
              location: { ...locked.location, path: "EAST/S/B2" },
            }),
        ],
        ...baseScannerRoutes(current, current),
        [
          "/move",
          () =>
            Response.json(
              RECORDED_MOVE_RESPONSE({
                currentLocationPath: current.location.path,
                destinationPath: "EAST/S/B2",
                replayed: true,
              }),
            ),
        ],
      ]),
    );
    mod.initStockScanner();
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="putaway"]')!
      .click();
    await submitCode("B2");
    await submitCode("SPK-1");
    expect(document.getElementById("stock-scanner-status")!.textContent).toBe(
      "movedReplayed:EAST/S/B2,SPK-1 movedNowAt:WEST/S/B2",
    );
    expect(
      document.getElementById("stock-scanner-putaway-target")!.textContent,
    ).toContain("WEST/S/B2");
    document
      .querySelector<HTMLButtonElement>('[data-inspect-item="10"]')!
      .click();
    await drain();
    expect(
      document.getElementById("stock-scanner-panel")!.textContent,
    ).toContain("WEST/S/B2");
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="audit"]')!
      .click();
    await submitCode("B2");
    await submitCode("SPK-1");
    document
      .querySelector<HTMLButtonElement>('[data-audit-move="10"]')!
      .click();
    await drain();
    expect(
      document.getElementById("stock-scanner-audit-target")!.textContent,
    ).toBe("WEST/S/B2");
  });

  it("renders recorded replay counts, distinguishes live location now, handles legacy_unknown without fake zeroes, and offers fresh inspect", async () => {
    dom.installDom(pageHtml("", true));
    const mod = await import("#src/ui/client/stock-scanner.ts");
    const mock = {
      mode: "recorded-moved" as
        | "audit-moved"
        | "legacy-moved"
        | "legacy-same"
        | "recorded-moved",
    };
    const liveAtB3 = ITEM_INSPECT({
      item: { ...ITEM_INSPECT().item, location_id: 3, revision: 4 },
      location: { id: 3, name: "Bin B3", path: "B3", status: "active" },
    });
    const extraAtC5 = extraAtC5Inspect();

    using _fetch = stubFetch(
      routeFetch([
        ["/warehouse/scan?q=B2", () => Response.json(SCAN_B2)],
        ...baseScannerRoutes(extraAtC5, liveAtB3),
        [
          "/move",
          () => {
            if (mock.mode === "recorded-moved") {
              return Response.json(
                RECORDED_MOVE_RESPONSE({
                  currentLocationId: 3,
                  currentLocationPath: "B3",
                  movedAccessories: [
                    { id: 9, name: "Cable", revision: 2, sku: "CAB-1" },
                  ],
                  partialMoves: [{ count: 2, out: 3, sku: "CAB-1" }],
                  replayed: true,
                  skippedAccessories: [
                    { id: 8, name: "Mic", reason: "not_movable", sku: "MIC-1" },
                  ],
                }),
              );
            }
            if (mock.mode === "legacy-same") {
              return Response.json({
                current_location_path: "B2",
                item: { ...ITEM_INSPECT().item, location_id: 2, revision: 3 },
                location_capacity: CAP(false, 1000),
                receipt: { kind: "legacy_unknown" },
                replayed: true,
              });
            }
            if (mock.mode === "legacy-moved") {
              return Response.json({
                current_location_path: "B3",
                item: { ...ITEM_INSPECT().item, location_id: 3, revision: 4 },
                location_capacity: CAP(false, 1000),
                receipt: { kind: "legacy_unknown" },
                replayed: true,
              });
            }
            return Response.json(
              RECORDED_MOVE_RESPONSE({
                currentLocationId: 3,
                currentLocationPath: "B3",
                replayed: true,
                sku: "EXTRA-1",
              }),
            );
          },
        ],
      ]),
    );

    const { panel, retryBar, status } = initScannerControls(mod);

    // Lock B2 in putaway mode.
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="putaway"]')!
      .click();
    await submitCode("B2");

    // 1. Recorded replay where item has moved away to B3: shows original B2 receipt + movedNowAt:B3 + Inspect button.
    await submitCode("SPK-1");
    expect(status.textContent).toContain("movedReplayed:B2,SPK-1");
    expect(status.textContent).toContain("partialReceipt:2,3,CAB-1");
    expect(status.textContent).toContain("accessoriesMoved:1");
    expect(status.textContent).toContain(
      "accessoriesSkipped:1 MIC-1: skip_not_movable",
    );
    expect(status.textContent).toContain("movedNowAt:B3");
    const inspectBtn = retryBar.querySelector<HTMLButtonElement>(
      '[data-inspect-item="10"]',
    );
    expect(inspectBtn).not.toBeNull();
    inspectBtn!.click();
    await drain();
    expect(panel.textContent).toContain("SPK-1 — Speaker");
    expect(panel.textContent).toContain("B3");
    expect(retryBar.classList.contains("hidden")).toBe(true);

    // 2. Legacy unknown replay while item is still at B2: no fake 0 counts, no movedNowAt, offers fresh inspect.
    // single-assignment-ignore: switches mock response to legacy-same replay
    mock.mode = "legacy-same";
    await submitCode("SPK-1");
    expect(status.textContent).toBe("movedLegacyUnknown:B2,SPK-1");
    expect(status.textContent).not.toContain("accessoriesMoved");
    expect(status.textContent).not.toContain("accessoriesSkipped");
    expect(status.textContent).not.toContain("movedNowAt");
    expect(
      retryBar.querySelector<HTMLButtonElement>('[data-inspect-item="10"]'),
    ).not.toBeNull();

    // 3. Legacy unknown replay after item moved to B3: appends movedNowAt:B3 and offers inspect.
    // single-assignment-ignore: switches mock response to legacy-moved replay
    mock.mode = "legacy-moved";
    await submitCode("SPK-1");
    expect(status.textContent).toBe(
      "movedLegacyUnknown:B2,SPK-1 movedNowAt:B3",
    );
    expect(
      retryBar.querySelector<HTMLButtonElement>('[data-inspect-item="10"]'),
    ).not.toBeNull();

    // 4. Audit mode Move here replay where item already moved to B3: stays unexpected at B3 (not added to expected at B2).
    // single-assignment-ignore: switches mock response to audit-moved replay
    mock.mode = "audit-moved";
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="audit"]')!
      .click();
    await submitCode("B2");
    await submitCode("EXTRA-1");
    document
      .querySelector<HTMLButtonElement>('[data-audit-move="99"]')!
      .click();
    await drain();
    expect(status.textContent).toContain("movedReplayed:B2,EXTRA-1");
    expect(status.textContent).toContain("movedNowAt:B3");
    expect(panel.textContent).toContain("auditUnexpectedHeading:1");
    expect(
      retryBar.querySelector<HTMLButtonElement>('[data-inspect-item="99"]'),
    ).not.toBeNull();
  });

  it("distinguishes manual hold from order reservation in inspect view", async () => {
    dom.installDom(pageHtml("", true));
    const mod = await import("#src/ui/client/stock-scanner.ts");
    const reserved = (id: number, manualHold: boolean) =>
      ITEM_INSPECT({
        held_quantity: manualHold ? 2 : 0,
        item: {
          ...ITEM_INSPECT().item,
          id,
          status: manualHold ? "available" : "reserved",
        },
      });
    using _fetch = stubFetch(
      routeFetch([
        [
          "/warehouse/scan?q=HOLD-1",
          () => Response.json({ ...SCAN_SPK, code: "HOLD-1", id: 22 }),
        ],
        [
          "/warehouse/scan?q=RES-1",
          () => Response.json({ ...SCAN_SPK, code: "RES-1", id: 23 }),
        ],
        [
          "/warehouse/inspect?kind=stock_item&id=22",
          () => Response.json(reserved(22, true)),
        ],
        [
          "/warehouse/inspect?kind=stock_item&id=23",
          () => Response.json(reserved(23, false)),
        ],
      ]),
    );
    mod.initStockScanner();
    const panel = document.getElementById("stock-scanner-panel")!;
    await submitCode("HOLD-1");
    expect(panel.textContent).toContain("manualHold");
    expect(panel.textContent).not.toContain("orderReserved");
    await submitCode("RES-1");
    expect(panel.textContent).toContain("orderReserved");
    expect(panel.textContent).not.toContain("manualHold");
  });

  it("cancels in-flight work on Clear, locks double clicks, refreshes sibling bin paths, handles stream/schema faults, and keeps on-hand audit replays", async () => {
    dom.installDom(pageHtml("", true));
    const mod = await import("#src/ui/client/stock-scanner.ts");
    const heldMove = Promise.withResolvers<Response>();
    const moveStarted = Promise.withResolvers<void>();
    const moveKeys: string[] = [];
    const transKeys: string[] = [];
    const state = {
      auditMoveCount: 0,
      badBodyOnce: true,
      missingStatus: "available" as "available" | "missing",
      streamDropOnce: true,
    };
    const sibling = {
      id: 77,
      location_id: 2,
      location_path: "EAST/S/B2",
      name: "Sibling",
      quantity: 1,
      revision: 1,
      sku: "SIB-1",
      status: "available" as const,
    };
    const otherBin = {
      ...ITEM_INSPECT().item,
      id: 88,
      location_id: 9,
      name: "Other",
      sku: "OTH-1",
    };
    const extraAtC5 = extraAtC5Inspect();
    const otherInspect = ITEM_INSPECT({
      item: otherBin,
      location: { id: 9, name: "Bin C9", path: "C9", status: "active" },
    });
    const spkAtB2 = ITEM_INSPECT({
      item: { ...ITEM_INSPECT().item, location_id: 2, revision: 3 },
      location: { id: 2, name: "Bin B2", path: "WEST/S/B2", status: "active" },
    });

    using _fetch = stubFetch(
      routeFetch([
        ["/warehouse/scan?q=B2", () => Response.json(SCAN_B2)],
        [
          "/warehouse/scan?q=DROP",
          () => {
            if (state.streamDropOnce) {
              // single-assignment-ignore: toggle one-shot body stream drop
              state.streamDropOnce = false;
              const res = new Response("{}");
              // single-assignment-ignore: simulate mid-stream text read failure
              res.text = () => Promise.reject(new Error("stream reset"));
              return res;
            }
            return Response.json(SCAN_SPK);
          },
        ],
        [
          "/warehouse/scan?q=OTH-1",
          () => Response.json({ ...SCAN_SPK, code: "OTH-1", id: 88 }),
        ],
        [
          "/warehouse/inspect?kind=stock_location&id=2",
          () =>
            Response.json({
              ...LOC_INSPECT(),
              expected_items: [sibling],
              location: { ...LOC_INSPECT().location, path: "EAST/S/B2" },
            }),
        ],
        [
          "/warehouse/inspect?kind=stock_item&id=88",
          () => Response.json(otherInspect),
        ],
        ...baseScannerRoutes(extraAtC5, spkAtB2),
        [
          "/move",
          (init) => {
            const parsed = JSON.parse(String(init?.body)) as {
              idempotency_key: string;
            };
            // single-assignment-ignore: record submitted move idempotency keys
            moveKeys.push(parsed.idempotency_key);
            if (moveKeys.length === 1) {
              moveStarted.resolve();
              return heldMove.promise;
            }
            // single-assignment-ignore: count audit move invocations
            state.auditMoveCount += 1;
            return Response.json(
              RECORDED_MOVE_RESPONSE({
                currentLocationId: 2,
                currentLocationPath: "WEST/S/B2",
                destinationPath: "EAST/S/B2",
                replayed: false,
                sku: "EXTRA-1",
              }),
            );
          },
        ],
        [
          "/transition",
          (init) => {
            const parsed = JSON.parse(String(init?.body)) as {
              idempotency_key: string;
            };
            // single-assignment-ignore: record submitted transition idempotency keys
            transKeys.push(parsed.idempotency_key);
            if (state.badBodyOnce) {
              // single-assignment-ignore: return one malformed 200 write response
              state.badBodyOnce = false;
              return Response.json({ invalid: true });
            }
            return Response.json({
              item: {
                ...ITEM_INSPECT().item,
                id: 77,
                revision: 2,
                sku: "SIB-1",
                status: state.missingStatus,
              },
              replayed: true,
            });
          },
        ],
      ]),
    );

    const { panel, retryBar, status } = initScannerControls(mod);
    const putawayTarget = document.getElementById(
      "stock-scanner-putaway-target",
    )!;

    // 1. Mid-stream res.text() failure triggers networkError retry.
    await submitCode("DROP");
    expect(status.textContent).toBe("networkError");
    retryBar.querySelector<HTMLButtonElement>("[data-scanner-retry]")!.click();
    await drain();
    expect(panel.textContent).toContain("SPK-1 — Speaker");

    // 2. Clear location in Putaway cancels in-flight move without resurrecting label.
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="putaway"]')!
      .click();
    await submitCode("B2");
    const pendingMove = submitCode("SPK-1");
    await moveStarted.promise;
    document.getElementById("stock-scanner-putaway-clear")!.click();
    heldMove.resolve(
      Response.json(
        RECORDED_MOVE_RESPONSE({
          currentLocationPath: "WEST/S/B2",
          destinationPath: "EAST/S/B2",
          replayed: false,
        }),
      ),
    );
    await pendingMove;
    expect(putawayTarget.textContent).toBe("putawayNeedLocation");

    // 3. Audit mode: parent shelf refresh relabels sibling in moved bin, NOT other-bin item;
    //    double-clicking Move here sends only one request; malformed 200 write keeps key for retry;
    //    replayed Report missing when item is now Available keeps it in expected list + offers Inspect.
    document
      .querySelector<HTMLButtonElement>('[data-scan-mode="audit"]')!
      .click();
    await submitCode("B2");
    await submitCode("OTH-1");
    await submitCode("EXTRA-1");
    const moveBtn = panel.querySelector<HTMLButtonElement>(
      '[data-audit-move="99"]',
    )!;
    moveBtn.click();
    moveBtn.click();
    await drain();
    expect(state.auditMoveCount).toBe(1);
    expect(panel.textContent).toContain("WEST/S/B2");
    expect(panel.textContent).toContain("C9");
    expect(panel.textContent).not.toContain("EAST/S/B2");

    // Report missing on sibling: first 200 body is malformed -> pageError + retry with SAME key ->
    // replay returns Available -> stays in expected list + shows truthful replay + offers Inspect.
    panel
      .querySelector<HTMLButtonElement>('[data-audit-missing="77"]')!
      .click();
    await drain();
    expect(status.textContent).toBe("pageError");
    retryBar.querySelector<HTMLButtonElement>("[data-scanner-retry]")!.click();
    await drain();
    expect(transKeys).toHaveLength(2);
    expect(transKeys[0]).toBe(transKeys[1]);
    expect(status.textContent).toBe(
      "statusUpdatedReplayed:Report missing,SIB-1,Available",
    );
    expect(
      retryBar.querySelector<HTMLButtonElement>('[data-inspect-item="77"]'),
    ).not.toBeNull();
    expect(panel.textContent).toContain("SIB-1");
  });
});

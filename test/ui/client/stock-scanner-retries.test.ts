/// <reference lib="dom" />

import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import {
  CAP,
  drain,
  ITEM_INSPECT,
  LOC_INSPECT,
  openStockScanner,
  SCAN_B2,
  SCAN_SPK,
  submitCode,
} from "#test/ui/client/stock-scanner-fixtures.ts";
import { requestLines, stubFetch } from "#test-utils/fetch-stub.ts";
import { createDomInstaller } from "#test-utils/happy-dom.ts";

const button = (selector: string) =>
  document.querySelector<HTMLButtonElement>(selector)!;
const text = (suffix: string) =>
  document.getElementById(`stock-scanner-${suffix}`)!.textContent;
const retry = async () => {
  button("[data-scanner-retry]").click();
  await drain();
};
const scanBin = async (mode: "putaway" | "audit") => {
  using _fetch = stubFetch(
    Response.json(SCAN_B2),
    Response.json(LOC_INSPECT()),
  );
  button(`[data-scan-mode="${mode}"]`).click();
  await submitCode("B2");
  expect(text(`${mode}-target`)).toContain("B2");
};
const moved = () =>
  Response.json({
    item: { ...ITEM_INSPECT().item, location_id: 2, revision: 3 },
    location_capacity: CAP(),
    moved_accessories: [],
    replayed: true,
    skipped_accessories: [],
  });

const postBodies = (requests: ReturnType<typeof stubFetch>) =>
  requests.calls.flatMap(({ args }) => {
    const init: RequestInit | undefined = args[1];
    return init?.method === "POST" ? [JSON.parse(String(init.body))] : [];
  });

describe("warehouse scanner retries", () => {
  const dom = createDomInstaller(["Element"]);
  beforeEach(() => openStockScanner(dom));
  afterEach(() => dom.cleanup());

  it("keeps the same status change through a double tap, a lost stream and an invalid success", async () => {
    await scanBin("audit");
    const first = Promise.withResolvers<Response>();
    using requests = stubFetch(
      () => first.promise,
      Response.json({ replayed: true }),
      Response.json({
        item: { ...ITEM_INSPECT().item, revision: 3, status: "missing" },
        replayed: true,
      }),
    );
    const missing = button('[data-audit-missing="10"]');
    missing.click();
    missing.click();
    expect(requestLines(requests)).toEqual([
      "POST /api/admin/stock-items/10/transition",
    ]);
    first.resolve(
      new Response(
        new ReadableStream({
          start: (controller) => controller.error(new Error("connection lost")),
        }),
      ),
    );
    await drain();
    expect(text("status")).toBe("networkError");
    await retry();
    expect(text("status")).toBe("pageError");
    expect(text("panel")).toContain("SPK-1");
    missing.click();
    await retry();
    const bodies = postBodies(requests);
    expect(bodies[0]).toMatchObject({
      event: "report_missing",
      idempotency_key: expect.stringMatching(/^[a-f0-9]{32}$/),
      revision: 2,
    });
    expect(bodies).toEqual([bodies[0], bodies[0], bodies[0]]);
    expect(text("panel")).not.toContain("SPK-1");
    expect(text("panel")).toContain("MIC-1");
  });

  it("keeps a returned item on the audit with its latest revision until it leaves the bin", async () => {
    await scanBin("audit");
    const item = { ...ITEM_INSPECT().item, location_id: 2, revision: 4 };
    using requests = stubFetch(
      Response.json({ item, replayed: true }),
      Response.json({
        item: { ...item, location_id: 1, revision: 7 },
        replayed: true,
      }),
    );
    const selector = '[data-audit-missing="10"]';
    button(selector).click();
    await drain();
    expect(text("panel")).toContain("SPK-1");
    button(selector).click();
    await drain();
    expect(postBodies(requests).map((body) => body.revision)).toEqual([2, 4]);
    expect(text("panel")).not.toContain("SPK-1");
    expect(text("panel")).toContain("MIC-1");
  });

  it("uses the latest scan and move result instead of the initial bin list", async () => {
    await scanBin("audit");
    const otherBin = ITEM_INSPECT();
    const here = LOC_INSPECT(2, "WEST/B2");
    const inspected = (location_id: number, revision: number) => ({
      ...otherBin.item,
      location_id,
      revision,
    });
    using requests = stubFetch(
      Response.json(SCAN_SPK),
      Response.json(otherBin),
      Response.json({
        item: inspected(3, 4),
        location_capacity: CAP(),
        moved_accessories: [],
        replayed: true,
        skipped_accessories: [],
      }),
      Response.json(SCAN_SPK),
      Response.json(
        ITEM_INSPECT({ item: inspected(2, 5), location: here.location }),
      ),
    );
    await submitCode("SPK-1");
    const selector = '[data-audit-move="10"]';
    expect(text("status")).toContain("auditUnexpected");
    button(selector).click();
    await drain();
    expect(text("panel")).toContain("auditUnexpectedHeading:1");
    expect(button(selector).getAttribute("data-item-revision")).toBe("4");
    expect(text("panel")).not.toContain("A1");
    expect(text("panel")).toContain("auditScanAgain");
    expect(text("audit-target")).toBe("B2");
    await submitCode("SPK-1");
    expect(text("audit-target")).toBe("WEST/B2");
    expect(text("panel")).toContain("auditMatchedHeading:1");
    expect(text("panel")).toContain("MIC-1 — Mic (WEST/B2, Available)");
    expect(postBodies(requests)).toHaveLength(1);
  });

  it("keeps a part loan off Report missing and a full loan off Move here", async () => {
    const bin = LOC_INSPECT();
    const item = { ...ITEM_INSPECT().item, location_id: 2, quantity: 5 };
    const expected_items = bin.expected_items.map((row) => ({
      ...row,
      total_quantity: 5,
    }));
    using _fetch = stubFetch(
      Response.json(SCAN_B2),
      Response.json({ ...bin, expected_items }),
      Response.json(SCAN_SPK),
      Response.json(
        ITEM_INSPECT({ item, location: bin.location, on_hand_quantity: 0 }),
      ),
    );
    button('[data-scan-mode="audit"]').click();
    await submitCode("B2");
    expect(text("panel")).toContain("auditMissingHeading:2");
    expect(document.querySelector('[data-audit-missing="10"]')).toBeNull();
    await submitCode("SPK-1");
    expect(text("panel")).toContain("auditUnexpectedHeading:1");
    expect(document.querySelector('[data-audit-move="10"]')).toBeNull();
  });

  it("does not offer Move here for a checked-out item in the same bin", async () => {
    await scanBin("audit");
    using _fetch = stubFetch(
      Response.json(SCAN_SPK),
      Response.json(
        ITEM_INSPECT({
          item: {
            ...ITEM_INSPECT().item,
            location_id: 2,
            status: "checked_out",
          },
          location: LOC_INSPECT().location,
          on_hand_quantity: 0,
        }),
      ),
    );
    await submitCode("SPK-1");
    expect(text("panel")).toContain("SPK-1 — Speaker (B2, Checked out)");
    expect(text("panel")).toContain("auditUnexpectedHeading:1");
    expect(document.querySelector('[data-audit-move="10"]')).toBeNull();
  });

  it("retries only the confirmed move, even if the accessory choice changes", async () => {
    await scanBin("putaway");
    using requests = stubFetch(
      Response.json(SCAN_SPK),
      Response.json(ITEM_INSPECT()),
      Response.json(
        {
          code: "location_overloaded",
          error: "Over limit",
          overload: {
            location_id: 2,
            location_path: "B2",
            max_volume_cm3: null,
            max_weight_g: 1000,
            projected_volume_cm3: 0,
            projected_weight_g: 1200,
          },
        },
        { status: 409 },
      ),
      new Response("", { status: 503 }),
      moved(),
    );
    await submitCode("SPK-1");
    button("#scanner-confirm-yes").click();
    await drain();
    expect(text("status")).toBe("serverError");
    document.getElementById("stock-scanner-include-accessories")!.click();
    await retry();
    const [first, confirmed, repeated] = postBodies(requests);
    expect(first).toMatchObject({
      allow_overload: false,
      include_accessories: true,
      location_id: 2,
    });
    expect(confirmed).toEqual({ ...first, allow_overload: true });
    expect(repeated).toEqual(confirmed);
    expect(text("status")).toContain("movedReplayed");
  });

  it("ignores a repeated scan during a move and its late reply after Clear location", async () => {
    await scanBin("putaway");
    const held = Promise.withResolvers<Response>();
    using requests = stubFetch(
      Response.json(SCAN_SPK),
      Response.json(ITEM_INSPECT()),
      () => held.promise,
      Response.json(SCAN_SPK),
      Response.json(ITEM_INSPECT()),
    );
    await submitCode("SPK-1");
    await submitCode(" SPK-1 ");
    expect(requestLines(requests)).toEqual([
      "GET /api/admin/warehouse/scan?q=SPK-1",
      "GET /api/admin/warehouse/inspect?kind=stock_item&id=10",
      "POST /api/admin/stock-items/10/move",
    ]);
    button("#stock-scanner-putaway-clear").click();
    button('[data-scan-mode="inspect"]').click();
    await submitCode("SPK-1");
    held.resolve(moved());
    await drain();
    expect(text("putaway-target")).toBe("putawayNeedLocation");
    expect(text("panel")).toContain("SPK-1 — Speaker");
    expect(text("status")).not.toContain("movedReplayed");
  });

  it("removes a failed audit action and its retry on Clear location", async () => {
    await scanBin("audit");
    using requests = stubFetch(
      new TypeError("offline"),
      Response.json(SCAN_SPK),
    );
    button('[data-audit-missing="11"]').click();
    await drain();
    expect(text("retry-bar")).toBe("retryAction");
    button("#stock-scanner-audit-clear").click();
    expect(text("retry-bar")).toBe("");
    expect(text("panel")).toBe("");
    await submitCode("SPK-1");
    expect(text("status")).toBe("auditNeedLocation");
    expect(postBodies(requests)).toHaveLength(1);
  });

  it("does not start a write after Clear location interrupts the item lookup", async () => {
    await scanBin("putaway");
    const held = Promise.withResolvers<Response>();
    using requests = stubFetch(Response.json(SCAN_SPK), () => held.promise);
    await submitCode("SPK-1");
    button("#stock-scanner-putaway-clear").click();
    held.resolve(Response.json(ITEM_INSPECT()));
    await drain();
    expect(text("putaway-target")).toBe("putawayNeedLocation");
    expect(text("retry-bar")).toBe("");
    expect(postBodies(requests)).toEqual([]);
  });

  it("retries an unreadable scan without reusing the old error for a refused code", async () => {
    using _fetch = stubFetch(
      new Response("not JSON"),
      Response.json({ error: "Unknown code" }, { status: 404 }),
    );
    await submitCode("NEW");
    expect(text("status")).toBe("pageError");
    await retry();
    expect(text("status")).toBe("Unknown code");
    expect(text("retry-bar")).toBe("");
  });
});

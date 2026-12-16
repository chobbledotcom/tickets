/// <reference lib="dom" />

import { encode } from "uqr";
import { STOCK_SCANNER_WORDS } from "#shared/stock/scanner.ts";
import type { FetchResponder } from "#test-utils/fetch-stub.ts";
import { fireEvent } from "#test-utils/happy-dom.ts";

/** The labels that the tests read. Every other word shows its own name. */
const LABELS: Record<string, string> = {
  itemEvent_check_out: "Check out",
  itemEvent_report_missing: "Report missing",
  itemStatus_available: "Available",
  itemStatus_checked_out: "Checked out",
  itemStatus_missing: "Missing",
};

const WORDS_JSON = JSON.stringify(
  Object.fromEntries(
    Object.entries(STOCK_SCANNER_WORDS).map(([name, spec]) => [
      name,
      LABELS[name] ??
        (spec.holes.length === 0
          ? name
          : `${name}:${spec.holes.map((h) => `{${h}}`).join(",")}`),
    ]),
  ),
);

export const SCAN_SPK = {
  code: "SPK-1",
  id: 10,
  kind: "stock_item",
  name: "Speaker",
  path: "/admin/stock/items/10",
  scan_token: "1234567890123456789012",
  scan_url: "https://localhost/admin/stock/scan/i/1234567890123456789012",
  status: "available",
};

export const SCAN_B2 = {
  code: "B2",
  id: 2,
  kind: "stock_location",
  name: "Bin B2",
  path: "/admin/stock/locations/2",
  scan_token: "2234567890123456789012",
  scan_url: "https://localhost/admin/stock/scan/l/2234567890123456789012",
  status: "active",
};

export const SCAN_EXTRA = {
  code: "EXTRA-1",
  id: 99,
  kind: "stock_item",
  name: "Extra",
  path: "/admin/stock/items/99",
  scan_token: "9934567890123456789012",
  scan_url: "https://localhost/admin/stock/scan/i/9934567890123456789012",
  status: "available",
};

export const SCAN_PARTIAL = {
  ...SCAN_SPK,
  code: "PART-1",
  id: 20,
  name: "Cables",
};

export const SCAN_OVERFLOW = {
  ...SCAN_SPK,
  code: "OVF-1",
  id: 21,
  name: "Big kit",
  status: "checked_out",
};

export const TRANSITION_RESPONSE = (replayed: boolean) => ({
  item: {
    id: 10,
    location_id: 1,
    name: "Speaker",
    quantity: 1,
    revision: 3,
    sku: "SPK-1",
    status: "checked_out",
    tracking_mode: "unit",
    weight_g: 500,
  },
  replayed,
});

export const makeQrImage = (text: string): ImageData => {
  const modules = encode(text, { border: 2 }).data;
  const scale = 4;
  const side = modules.length * scale;
  const data = Uint8ClampedArray.from({ length: side * side * 4 }, (_, idx) => {
    const channel = idx % 4;
    if (channel === 3) return 255;
    const pixel = (idx - channel) / 4;
    const x = Math.floor((pixel % side) / scale);
    const y = Math.floor(Math.floor(pixel / side) / scale);
    return modules[y]?.[x] ? 0 : 255;
  });
  return { colorSpace: "srgb", data, height: side, width: side };
};

export const CAP = (
  overloaded: boolean,
  maxWeight: number | null,
  maxVolume: number | null = 500,
) => ({
  footprint_cm2: {
    measured_items: 1,
    packed_inside: 0,
    total: 50,
    unmeasured_items: 0,
  },
  item_count: 1,
  total_quantity: 1,
  volume_cm3: {
    max: maxVolume,
    measured_items: 1,
    overloaded,
    packed_inside: 0,
    percent: maxVolume === null ? null : 20,
    remaining: maxVolume === null ? null : 400,
    unmeasured_items: 0,
    used: 100,
  },
  weight_g: {
    max: maxWeight,
    measured_items: 1,
    overloaded,
    percent: maxWeight === null ? null : 50,
    remaining: maxWeight === null ? null : 500,
    unmeasured_items: maxWeight === null ? 1 : 0,
    used: 500,
  },
});

export const ITEM_INSPECT = (overrides: Record<string, unknown> = {}) => ({
  accessories: [
    {
      accessory_item_id: 9,
      location_path: "A1",
      name: "Cable",
      packed_inside_parent: false,
      quantity_required: 1,
      required_in_kit: true,
      sku: "CAB-1",
      status: "available",
    },
  ],
  allocated_quantity: 0,
  allowed_events: ["check_out", "report_missing"],
  attributes: [{ attribute_name: "Colour", option_text: "Black" }],
  checked_out_quantity: 0,
  item: {
    attribute_option_ids: [],
    description: "",
    height_mm: null,
    id: 10,
    item_kind: "primary",
    length_mm: null,
    location_id: 1,
    name: "Speaker",
    pool_id: null,
    quantity: 1,
    revision: 2,
    scan_token: "1234567890123456789012",
    sku: "SPK-1",
    status: "available",
    tracking_mode: "unit",
    weight_g: 500,
    width_mm: null,
  },
  kind: "stock_item",
  kit_summary: {
    footprint_cm2: {
      measured_items: 0,
      packed_inside: 0,
      total: 0,
      unmeasured_items: 0,
    },
    readiness: {
      blocking: [],
      kind: "complete",
      optional_count: 0,
      ready: 1,
      reserved_count: 0,
      total: 1,
    },
    volume_cm3: {
      measured_items: 0,
      packed_inside: 0,
      total: 0,
      unmeasured_items: 0,
    },
    weight_g: {
      measured_items: 0,
      packed_inside: 0,
      total: 0,
      unmeasured_items: 0,
    },
  },
  location: { id: 1, name: "Bin A1", path: "A1", status: "active" },
  manual_hold: false,
  ...overrides,
});

export const PARTIAL_BLOCKED_INSPECT = () => {
  const base = ITEM_INSPECT();
  return {
    ...base,
    checked_out_quantity: 3,
    item: {
      ...base.item,
      id: 20,
      name: "Cables",
      quantity: 5,
      sku: "PART-1",
      tracking_mode: "bulk",
    },
    kit_summary: {
      ...base.kit_summary,
      readiness: {
        ...base.kit_summary.readiness,
        blocking: [
          {
            available_quantity: 0,
            item_id: 9,
            name: "Cable",
            reason: "status",
            required_quantity: 1,
            sku: "CAB-1",
            status: "missing",
          },
          {
            available_quantity: 2,
            item_id: 11,
            name: "XLR",
            reason: "short_quantity",
            required_quantity: 4,
            sku: "XLR-1",
            status: "available",
          },
        ],
        kind: "incomplete",
        ready: 0,
        total: 2,
      },
    },
  };
};

export const OVERFLOW_OUT_INSPECT = () => {
  const base = ITEM_INSPECT();
  return {
    ...base,
    checked_out_quantity: 1,
    item: {
      ...base.item,
      id: 21,
      name: "Big kit",
      sku: "OVF-1",
      status: "checked_out",
    },
    kit_summary: {
      ...base.kit_summary,
      readiness: {
        ...base.kit_summary.readiness,
        kind: "quantity_overflow",
      },
    },
  };
};

export const LOC_INSPECT = () => ({
  allowed_events: ["mark_full", "retire"],
  capacity: CAP(false, 1000),
  expected_items: [
    {
      id: 10,
      location_id: 2,
      location_path: "B2",
      name: "Speaker",
      quantity: 1,
      revision: 2,
      sku: "SPK-1",
      status: "available",
    },
    {
      id: 11,
      location_id: 2,
      location_path: "B2",
      name: "Mic",
      quantity: 1,
      revision: 1,
      sku: "MIC-1",
      status: "available",
    },
  ],
  kind: "stock_location",
  location: {
    attribute_option_ids: [],
    capacity: CAP(false, 1000),
    code: "B2",
    id: 2,
    inner_height_mm: null,
    inner_length_mm: null,
    inner_width_mm: null,
    kind: "bin",
    max_volume_cm3: 500,
    max_weight_g: 1000,
    name: "Bin B2",
    notes: "",
    parent_id: null,
    parent_path: "",
    path: "B2",
    revision: 1,
    scan_token: "2234567890123456789012",
    status: "active",
  },
});

export const pageHtml = (initialQuery: string, canEdit = true): string => `
  <meta name="csrf-token" content="csrf-123" />
  <div id="stock-scanner-root"
       data-can-edit="${canEdit ? "true" : "false"}"
       data-initial-query="${initialQuery}"
       data-words='${WORDS_JSON}'>
    <button data-scan-mode="inspect" type="button">Inspect</button>
    <button data-scan-mode="putaway" type="button">Put away</button>
    <button data-scan-mode="status" type="button">Status</button>
    <button data-scan-mode="audit" type="button">Audit</button>
    <video class="hidden" id="stock-scanner-video"></video>
    <button id="stock-scanner-camera-start" type="button">Start</button>
    <button class="hidden" id="stock-scanner-camera-stop" type="button">Stop</button>
    <form class="inline" id="stock-scanner-form">
      <input id="stock-scanner-input" value="${initialQuery}" />
      <button id="stock-scanner-submit" type="submit">Go</button>
    </form>
    <div class="hidden" id="stock-scanner-putaway-bar">
      <p id="stock-scanner-putaway-target"></p>
      <input checked id="stock-scanner-include-accessories" type="checkbox" />
      <button class="hidden" id="stock-scanner-putaway-clear" type="button">Clear</button>
    </div>
    <div class="hidden" id="stock-scanner-status-bar">
      <select id="stock-scanner-event"><option value="check_out">Check out</option></select>
    </div>
    <div class="hidden" id="stock-scanner-audit-bar">
      <p id="stock-scanner-audit-target"></p>
      <button class="hidden" id="stock-scanner-audit-clear" type="button">Clear</button>
    </div>
    <div class="hidden" id="stock-scanner-status"></div>
    <div class="hidden" id="stock-scanner-retry-bar"></div>
    <div class="hidden" id="stock-scanner-ambiguous"></div>
    <div id="stock-scanner-panel"></div>
    <div class="hidden" id="scanner-confirm">
      <p id="scanner-confirm-message"></p>
      <button id="scanner-confirm-yes" type="button">Yes</button>
      <button id="scanner-confirm-no" type="button">No</button>
      <button id="scanner-confirm-close" type="button">Close</button>
    </div>
  </div>
`;

export const drain = async (): Promise<void> => {
  for (const _hop of Array.from({ length: 30 })) await Promise.resolve();
};

export const submitCode = async (code: string): Promise<void> => {
  const input = document.getElementById(
    "stock-scanner-input",
  ) as HTMLInputElement;
  const form = document.getElementById("stock-scanner-form") as HTMLFormElement;
  // single-assignment-ignore: sets DOM input value for form submit test
  input.value = code;
  fireEvent(form, new Event("submit", { cancelable: true }));
  await drain();
};

export const routeFetch =
  (
    routes: readonly [
      string,
      (init?: RequestInit) => Response | Promise<Response>,
    ][],
    fallback: () => Response = () =>
      Response.json({ error: "Not found" }, { status: 404 }),
  ): FetchResponder =>
  (url, init) => {
    const u = String(url);
    const hit = routes.find(([match]) => u.includes(match));
    return hit ? hit[1](init) : fallback();
  };

export const stubScannerCamera = (
  getFrame: () => ImageData,
): { readonly stoppedCount: () => number } => {
  const camState = { stopped: 0, streamObj: null as unknown };
  const origCreate = document.createElement.bind(document);
  // single-assignment-ignore: stubs happy-dom canvas 2d context for camera test
  document.createElement = ((tag: string) => {
    const node = origCreate(tag);
    if (tag === "canvas") {
      Object.defineProperty(node, "getContext", {
        value: () => ({
          drawImage: () => {},
          getImageData: () => getFrame(),
        }),
      });
    }
    return node;
  }) as typeof document.createElement;
  const video = document.getElementById(
    "stock-scanner-video",
  ) as HTMLVideoElement;
  Object.defineProperty(video, "HAVE_ENOUGH_DATA", {
    configurable: true,
    value: 4,
  });
  Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
  Object.defineProperty(video, "videoWidth", { configurable: true, value: 2 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 2 });
  Object.defineProperty(video, "srcObject", {
    configurable: true,
    get: () => camState.streamObj,
    set: (value: unknown) => {
      // single-assignment-ignore: tracks fake video.srcObject in camera test
      camState.streamObj = value;
    },
  });
  Object.defineProperty(video, "play", {
    configurable: true,
    value: () => Promise.resolve(),
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: () =>
        Promise.resolve({
          getTracks: () => [
            {
              stop: () => {
                // single-assignment-ignore: counts fake track stop calls
                camState.stopped += 1;
              },
            },
          ],
        }),
    },
  });
  return { stoppedCount: () => camState.stopped };
};

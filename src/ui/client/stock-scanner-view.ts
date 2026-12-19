// effects: pure
/// <reference lib="dom" />
/**
 * Pure DOM builders and wire-response types for the warehouse QR scanner
 * (`/admin/stock/scanner`). Keeps rendering flat, XSS-safe (`textContent` /
 * `createElement` only — zero `innerHTML`), and independently unit-testable.
 */

import type * as v from "valibot";
import { compact } from "#fp";
import { onHandQuantityOf } from "#shared/stock/calculators.ts";
import { formatVolumeCm3, formatWeightG } from "#shared/stock/format.ts";
import { isStockItemOnHand } from "#shared/stock/machines.ts";
import type { AuditDiff, stockScannerWording } from "#shared/stock/scanner.ts";
import {
  STOCK_TARGETS,
  type StockTargetKind,
  stockCompactScanCode,
  stockOptionLabel,
} from "#shared/stock/targets.ts";
import type {
  LocationCapacitySchema,
  ScannerInspectResponseSchema,
  StockLocationOverloadConflictSchema,
  WarehouseScanConflictSchema,
  WarehouseScanResultSchema,
} from "#shared/stock/wire.ts";
import {
  createElement,
  labeledButton,
  textElement,
} from "#src/ui/client/dom.ts";

/**
 * @unread-fields schema-driven: Valibot response shape parsed from
 *   `GET /api/admin/warehouse/scan` by stock-scanner-modes.ts
 */
export type ScanWireResult = v.InferOutput<typeof WarehouseScanResultSchema>;
type ScanWireConflict = v.InferOutput<typeof WarehouseScanConflictSchema>;
type InspectWireResponse = v.InferOutput<typeof ScannerInspectResponseSchema>;
/**
 * @unread-fields schema-driven: Valibot response shape parsed from
 *   `GET /api/admin/warehouse/inspect` by stock-scanner-modes.ts
 */
export type InspectWireItem = Extract<
  InspectWireResponse,
  { readonly kind: "stock_item" }
>;
/**
 * @unread-fields schema-driven: Valibot response shape parsed from
 *   `GET /api/admin/warehouse/inspect` by stock-scanner-modes.ts
 */
export type InspectWireLocation = Extract<
  InspectWireResponse,
  { readonly kind: "stock_location" }
>;
type MoveOverloadConflict = v.InferOutput<
  typeof StockLocationOverloadConflictSchema
>;
type WireLocationCapacity = v.InferOutput<typeof LocationCapacitySchema>;
type AuditItem = InspectWireLocation["expected_items"][number];
export type AuditWireItem = Omit<AuditItem, "location_path" | "quantity"> & {
  /** Move and status replies give the location ID but not its path. */
  readonly location_path: string | null;
};
export type StockWording = ReturnType<typeof stockScannerWording>;

/** One button that the page's click delegate reads through `attrs`. */
export const actionButton = (
  label: string,
  attrs: Readonly<Record<string, string>>,
  className = "btn outline",
): HTMLButtonElement => {
  const button = labeledButton(label, className);
  for (const [key, value] of Object.entries(attrs)) {
    button.setAttribute(key, value);
  }
  return button;
};

/** One measure of a capacity line: its label, its load, and its limit. */
const capacityMeasure = (
  label: string,
  used: string,
  max: string | null,
  wording: StockWording,
): string =>
  `${label} ${max === null ? used : wording.format("ofLimit", { limit: max, load: used })}`;

/** Format capacity line for a location meter. A volume with no limit is
 *  left out. */
export const formatCapacityLine = (
  cap: WireLocationCapacity,
  wording: StockWording,
): string =>
  compact([
    wording.format("capacityItems", { count: cap.item_count }),
    capacityMeasure(
      wording.word("weightLabel"),
      formatWeightG(cap.weight_g.used),
      cap.weight_g.max === null ? null : formatWeightG(cap.weight_g.max),
      wording,
    ),
    cap.volume_cm3.max === null
      ? null
      : capacityMeasure(
          wording.word("volumeLabel"),
          formatVolumeCm3(cap.volume_cm3.used),
          formatVolumeCm3(cap.volume_cm3.max),
          wording,
        ),
  ]).join(" · ");

const overDimension = (
  projected: number,
  max: number | null,
  word: "volumeOver" | "weightOver",
  format: (value: number) => string,
  wording: StockWording,
): string | null =>
  max !== null && projected > max
    ? wording.format(word, { max: format(max), projected: format(projected) })
    : null;

/** Human-readable overload dimensions for the confirmation dialog. */
export const formatOverloadDetails = (
  overload: MoveOverloadConflict["overload"],
  wording: StockWording,
): string =>
  compact([
    overDimension(
      overload.projected_weight_g,
      overload.max_weight_g,
      "weightOver",
      formatWeightG,
      wording,
    ),
    overDimension(
      overload.projected_volume_cm3,
      overload.max_volume_cm3,
      "volumeOver",
      formatVolumeCm3,
      wording,
    ),
  ]).join(", ");

const KIND_LABEL_WORDS = {
  stock_item: "itemLabel",
  stock_location: "locationLabel",
} as const satisfies Record<StockTargetKind, string>;

/** Render `409` ambiguous scan choices into `container`. */
export const renderAmbiguousChoices = (
  container: HTMLElement,
  matches: ScanWireConflict["matches"],
  wording: StockWording,
): void => {
  const group = createElement("div", { className: "btn-group" });
  group.append(
    ...matches.map((match) =>
      actionButton(
        `${wording.word(KIND_LABEL_WORDS[match.kind])}: ${stockOptionLabel(match)}`,
        {
          "data-pick-scan": stockCompactScanCode(match.kind, match.scan_token),
        },
      ),
    ),
  );
  container.replaceChildren(
    textElement("p", wording.word("ambiguousPick")),
    group,
  );
  container.classList.remove("hidden");
};

type DetailRow = readonly [label: string, value: string];

const detailList = (rows: readonly DetailRow[]): HTMLElement => {
  const dl = createElement("dl");
  dl.append(
    ...rows.flatMap(([label, value]) => [
      textElement("dt", label),
      textElement("dd", value),
    ]),
  );
  return dl;
};

export type InspectViewOptions = {
  readonly canEdit: boolean;
  readonly wording: StockWording;
};

/** What one inspect card shows. */
type InspectCard = {
  readonly buttons: readonly HTMLElement[];
  readonly id: number;
  readonly rows: (DetailRow | null)[];
  readonly title: string;
};

const attributesRow = (
  data: InspectWireItem,
  wording: StockWording,
): DetailRow | null =>
  data.attributes.length === 0
    ? null
    : [
        wording.word("attributesLabel"),
        data.attributes
          .map((a) => `${a.attribute_name}: ${a.option_text}`)
          .join(", "),
      ];

const kitRow = (
  data: InspectWireItem,
  wording: StockWording,
): DetailRow | null =>
  data.accessories.length === 0
    ? null
    : [
        wording.word("kitLabel"),
        `${wording.format("kitReady", data.kit_summary.readiness)} (${data.accessories
          .map((a) => `${a.sku} [${wording.word(`itemStatus_${a.status}`)}]`)
          .join(", ")})`,
      ];

const stockAtLocation = (
  data: InspectWireItem,
  wording: StockWording,
): string => {
  const { quantity, status, tracking_mode: trackingMode } = data.item;
  const out = data.checked_out_quantity;
  const count = onHandQuantityOf({ quantity, status, trackingMode }, out);
  if (count === 0) return wording.word("noneHere");
  return out > 0
    ? wording.format("partialMove", { count, out })
    : String(count);
};

/** The card of a stock item, with its quick transition buttons. */
const itemCard = (
  data: InspectWireItem,
  wording: StockWording,
): InspectCard => ({
  buttons: data.allowed_events.map((event) =>
    actionButton(wording.word(`itemEvent_${event}`), {
      "data-inspect-event": event,
      "data-item-id": String(data.item.id),
      "data-item-revision": String(data.item.revision),
      "data-item-sku": data.item.sku,
    }),
  ),
  id: data.item.id,
  rows: [
    [
      wording.word("statusLabel"),
      data.item.status === "reserved"
        ? wording.word("orderReserved")
        : wording.word(`itemStatus_${data.item.status}`),
    ],
    [
      wording.word("locationLabel"),
      `${data.location.path} (${data.location.name})`,
    ],
    [wording.word("quantityLabel"), String(data.item.quantity)],
    [wording.word("onHand"), stockAtLocation(data, wording)],
    data.held_quantity > 0
      ? [wording.word("manualHold"), String(data.held_quantity)]
      : null,
    data.item.weight_g === null
      ? null
      : [wording.word("weightLabel"), formatWeightG(data.item.weight_g)],
    attributesRow(data, wording),
    kitRow(data, wording),
    ...data.kit_summary.readiness.blocking.map(
      (entry): DetailRow => [
        entry.sku,
        entry.reason === "status"
          ? wording.word(`itemStatus_${entry.status}`)
          : wording.format("kitShort", {
              available: entry.available_quantity,
              required: entry.required_quantity,
            }),
      ],
    ),
  ],
  title: stockOptionLabel({ code: data.item.sku, name: data.item.name }),
});

/** The card of a location, with its live capacity and its count of stock. */
const locationCard = (
  data: InspectWireLocation,
  wording: StockWording,
): InspectCard => ({
  buttons: [],
  id: data.location.id,
  rows: [
    [
      wording.word("statusLabel"),
      wording.word(`locationStatus_${data.location.status}`),
    ],
    [wording.word("capacityLabel"), formatCapacityLine(data.capacity, wording)],
    [wording.word("onHandHere"), String(data.expected_items.length)],
  ],
  title: stockOptionLabel({
    code: data.location.path,
    name: data.location.name,
  }),
});

/** Render the card of an inspected stock item or location. */
export const renderInspected = (
  panel: HTMLElement,
  data: InspectWireItem | InspectWireLocation,
  options: InspectViewOptions,
): void => {
  const card =
    data.kind === "stock_item"
      ? itemCard(data, options.wording)
      : locationCard(data, options.wording);
  const actions = createElement("div", { className: "btn-group" });
  actions.append(...card.buttons);
  if (options.canEdit) {
    actions.append(
      createElement("a", {
        className: "btn outline",
        href: `${STOCK_TARGETS[data.kind].basePath}/${card.id}`,
        textContent: options.wording.word("editRecord"),
      }),
    );
  }
  panel.replaceChildren(
    textElement("h2", card.title),
    detailList(compact(card.rows)),
    ...(actions.childElementCount > 0 ? [actions] : []),
  );
};

const auditSection = (
  heading: string,
  items: readonly AuditWireItem[],
  bin: InspectWireLocation["location"],
  wording: StockWording,
  buildAction?: (item: AuditWireItem) => HTMLButtonElement,
): HTMLElement => {
  const section = createElement("section");
  section.append(textElement("h3", heading));
  if (items.length === 0) {
    section.append(textElement("p", wording.word("auditNone")));
    return section;
  }
  const list = createElement("ul");
  list.append(
    ...items.map((item) => {
      const path =
        item.location_id === bin.id
          ? bin.path
          : (item.location_path ?? wording.word("auditScanAgain"));
      const li = textElement(
        "li",
        `${stockOptionLabel({ code: item.sku, name: item.name })} (${path}, ${wording.word(`itemStatus_${item.status}`)}) `,
      );
      if (buildAction !== undefined && isStockItemOnHand(item))
        li.append(buildAction(item));
      return li;
    }),
  );
  section.append(list);
  return section;
};

const auditActionButton = (
  label: string,
  attr: "data-audit-missing" | "data-audit-move",
  item: AuditWireItem,
): HTMLButtonElement =>
  actionButton(label, {
    [attr]: String(item.id),
    "data-item-revision": String(item.revision),
    "data-item-sku": item.sku,
  });

/** Render the live bin audit diff with explicit 1-click reconciliation buttons. */
export const renderAuditPanel = (
  panel: HTMLElement,
  bin: InspectWireLocation["location"],
  diff: AuditDiff<AuditWireItem>,
  wording: StockWording,
): void => {
  const heading = (
    word:
      | "auditMatchedHeading"
      | "auditMissingHeading"
      | "auditUnexpectedHeading",
    items: readonly AuditWireItem[],
  ): string => wording.format(word, { count: items.length });
  panel.replaceChildren(
    textElement("h2", wording.format("auditHeading", { path: bin.path })),
    auditSection(
      heading("auditMatchedHeading", diff.matched),
      diff.matched,
      bin,
      wording,
    ),
    auditSection(
      heading("auditUnexpectedHeading", diff.unexpected),
      diff.unexpected,
      bin,
      wording,
      (item) =>
        auditActionButton(wording.word("moveHere"), "data-audit-move", item),
    ),
    auditSection(
      heading("auditMissingHeading", diff.missing),
      diff.missing,
      bin,
      wording,
      (item) =>
        auditActionButton(
          wording.word("reportMissing"),
          "data-audit-missing",
          item,
        ),
    ),
  );
};

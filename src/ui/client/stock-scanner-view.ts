// effects: pure
/// <reference lib="dom" />
/**
 * Pure DOM builders and wire-response types for the warehouse QR scanner
 * (`/admin/stock/scanner`). Keeps rendering flat, XSS-safe (`textContent` /
 * `createElement` only — zero `innerHTML`), and independently unit-testable.
 */

import * as v from "valibot";
import { compact } from "#fp";
import { formatVolumeCm3, formatWeightG } from "#shared/stock/format.ts";
import type {
  StockItemEvent,
  StockItemStatus,
} from "#shared/stock/machines.ts";
import type { AuditDiff, stockScannerWording } from "#shared/stock/scanner.ts";
import type {
  LocationCapacitySchema,
  ScannerInspectResponseSchema,
  StockLocationOverloadConflictSchema,
  WarehouseScanConflictSchema,
  WarehouseScanResultSchema,
} from "#shared/stock/wire.ts";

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
/**
 * @unread-fields schema-driven: Valibot response shape parsed from
 *   `GET /api/admin/warehouse/inspect` by stock-scanner-modes.ts
 */
export type AuditWireItem = InspectWireLocation["expected_items"][number];
export type StockWording = ReturnType<typeof stockScannerWording>;

export const ApiErrorBodySchema = v.object({ error: v.string() });

const el = <Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[Tag] => {
  const node = document.createElement(tag);
  if (text !== undefined) {
    // single-assignment-ignore: fresh DOM element construction
    node.textContent = text;
  }
  if (className !== undefined) {
    // single-assignment-ignore: fresh DOM element construction
    node.className = className;
  }
  return node;
};

const actionButton = (
  label: string,
  attrs: Readonly<Record<string, string>>,
  className = "btn outline",
): HTMLButtonElement => {
  const button = el("button", label, className);
  // single-assignment-ignore: fresh DOM element construction
  button.type = "button";
  for (const [key, value] of Object.entries(attrs)) {
    button.setAttribute(key, value);
  }
  return button;
};

/** Format capacity line for a location meter. */
export const formatCapacityLine = (cap: WireLocationCapacity): string => {
  const parts: string[] = [
    `${cap.item_count} item(s)`,
    cap.weight_g.max !== null
      ? `Weight ${formatWeightG(cap.weight_g.used)} / ${formatWeightG(cap.weight_g.max)}`
      : `Weight ${formatWeightG(cap.weight_g.used)}`,
  ];
  if (cap.volume_cm3.max !== null) {
    // single-assignment-ignore: bounded local display parts list
    parts.push(
      `Volume ${formatVolumeCm3(cap.volume_cm3.used)} / ${formatVolumeCm3(cap.volume_cm3.max)}`,
    );
  }
  return parts.join(" · ");
};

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

/** Render `409` ambiguous scan choices into `container`. */
export const renderAmbiguousChoices = (
  container: HTMLElement,
  matches: ScanWireConflict["matches"],
  wording: StockWording,
): void => {
  const prompt = el("p", wording.word("ambiguousPick"));
  const group = el("div", undefined, "btn-group");
  for (const match of matches) {
    const kindLabel =
      match.kind === "stock_item"
        ? wording.word("itemLabel")
        : wording.word("locationLabel");
    const compactCode = `${match.kind === "stock_item" ? "whi" : "whl"}:${match.scan_token}`;
    group.append(
      actionButton(`${kindLabel}: ${match.code} — ${match.name}`, {
        "data-pick-scan": compactCode,
      }),
    );
  }
  container.replaceChildren(prompt, group);
  container.classList.remove("hidden");
};

const detailList = (
  rows: readonly (readonly [string, string])[],
): HTMLElement => {
  const dl = el("dl");
  for (const [label, value] of rows) {
    dl.append(el("dt", label), el("dd", value));
  }
  return dl;
};

export type InspectViewOptions = {
  readonly canEdit: boolean;
  readonly eventLabels: Readonly<Record<StockItemEvent, string>>;
  readonly statusLabels: Readonly<Record<StockItemStatus, string>>;
  readonly wording: StockWording;
};

const renderInspectCard = (
  panel: HTMLElement,
  spec: {
    readonly buttons?: readonly HTMLElement[];
    readonly canEdit: boolean;
    readonly editHref: string;
    readonly rows: readonly (readonly [string, string])[];
    readonly title: string;
    readonly wording: StockWording;
  },
): void => {
  const actions = el("div", undefined, "btn-group");
  for (const btn of spec.buttons ?? []) actions.append(btn);
  if (spec.canEdit) {
    const link = el("a", spec.wording.word("editRecord"), "btn outline");
    // single-assignment-ignore: fresh DOM link element
    link.href = spec.editHref;
    actions.append(link);
  }
  panel.replaceChildren(
    el("h2", spec.title),
    detailList(spec.rows),
    ...(actions.childElementCount > 0 ? [actions] : []),
  );
};

/** Render an inspected stock item card and its quick transition buttons. */
export const renderInspectedItem = (
  panel: HTMLElement,
  data: InspectWireItem,
  options: InspectViewOptions,
): void =>
  renderInspectCard(panel, {
    buttons: data.allowed_events.map((event) =>
      actionButton(options.eventLabels[event], {
        "data-inspect-event": event,
        "data-item-id": String(data.item.id),
        "data-item-revision": String(data.item.revision),
        "data-item-sku": data.item.sku,
      }),
    ),
    canEdit: options.canEdit,
    editHref: `/admin/stock/items/${data.item.id}`,
    rows: [
      ["Status", options.statusLabels[data.item.status]],
      ["Location", `${data.location.path} (${data.location.name})`],
      ["Quantity", String(data.item.quantity)],
      ...(data.item.weight_g !== null
        ? ([["Weight", formatWeightG(data.item.weight_g)]] as const)
        : []),
      ...(data.attributes.length > 0
        ? ([
            [
              "Attributes",
              data.attributes
                .map((a) => `${a.attribute_name}: ${a.option_text}`)
                .join(", "),
            ],
          ] as const)
        : []),
      ...(data.accessories.length > 0
        ? ([
            [
              "Kit",
              `${data.kit_summary.readiness.ready} / ${data.kit_summary.readiness.total} ready (${data.accessories
                .map((a) => `${a.sku} [${a.status}]`)
                .join(", ")})`,
            ],
          ] as const)
        : []),
    ],
    title: `${data.item.sku} — ${data.item.name}`,
    wording: options.wording,
  });

/** Render an inspected location card with live capacity and on-hand stock count. */
export const renderInspectedLocation = (
  panel: HTMLElement,
  data: InspectWireLocation,
  options: Pick<InspectViewOptions, "canEdit" | "wording">,
): void =>
  renderInspectCard(panel, {
    canEdit: options.canEdit,
    editHref: `/admin/stock/locations/${data.location.id}`,
    rows: [
      ["Status", data.location.status],
      ["Capacity", formatCapacityLine(data.capacity)],
      ["On hand here", String(data.expected_items.length)],
    ],
    title: `${data.location.path} — ${data.location.name}`,
    wording: options.wording,
  });

const auditSection = (
  heading: string,
  items: readonly AuditWireItem[],
  buildAction?: (item: AuditWireItem) => HTMLButtonElement,
): HTMLElement => {
  const section = el("section");
  section.append(el("h3", `${heading} (${items.length})`));
  if (items.length === 0) {
    section.append(el("p", "None"));
    return section;
  }
  const list = el("ul");
  for (const item of items) {
    const li = el(
      "li",
      `${item.sku} — ${item.name} (${item.location_path}, ${item.status}) `,
    );
    if (buildAction !== undefined) li.append(buildAction(item));
    list.append(li);
  }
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
  locationPath: string,
  diff: AuditDiff<AuditWireItem>,
  wording: StockWording,
): void => {
  const heading = el("h2", `Audit: ${locationPath}`);
  panel.replaceChildren(
    heading,
    auditSection("Matched", diff.matched),
    auditSection("Unexpected", diff.unexpected, (item) =>
      auditActionButton(wording.word("moveHere"), "data-audit-move", item),
    ),
    auditSection("Missing", diff.missing, (item) =>
      auditActionButton(
        wording.word("reportMissing"),
        "data-audit-missing",
        item,
      ),
    ),
  );
};

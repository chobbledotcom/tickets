/**
 * Single-record QR label tab panel and printable batch label sheet.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { generateQrSvg } from "#shared/qr.ts";
import {
  DEFAULT_LABEL_PRESET,
  labelSheetPresetHref,
  STOCK_LABEL_PRESETS,
  type StockLabel,
  type StockLabelPreset,
  type StockLabelPresetId,
  StockLabelPresetIdSchema,
  stockCompactScanCode,
  stockScanUrl,
} from "#shared/stock/labels-and-scans.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import type { AdminSession } from "#types";

const labelSubtitle = (label: StockLabel): string =>
  label.kind === "stock_location"
    ? t(`stock.location_kind.${label.subtitle}`)
    : label.subtitle;

const presetHref = (
  source: "item" | "location",
  id: number,
  preset: StockLabelPresetId,
  includeRelated = false,
): string =>
  `${adminPath("stockLabels", {})}?${new URLSearchParams({
    id: String(id),
    preset,
    source,
    ...(includeRelated
      ? { [source === "item" ? "include_kit" : "include_children"]: "1" }
      : {}),
  }).toString()}`;

/** QR label preview and print actions shown on a stock item or location's Label tab. */
export const StockLabelPanel = ({
  id,
  kind,
  scanToken,
}: {
  id: number;
  kind: StockTargetKind;
  scanToken: string;
}): JSX.Element => {
  const scanUrl = stockScanUrl(getEffectiveDomain(), kind, scanToken);
  const source = kind === "stock_item" ? "item" : "location";
  const readonlyFields: readonly [string, string][] = [
    ["stock.labels.scan_url", scanUrl],
    ["stock.labels.compact_code", stockCompactScanCode(kind, scanToken)],
  ];
  return (
    <article class="stock-label-panel">
      <div class="stock-label-preview">
        <Raw html={generateQrSvg(scanUrl)} />
      </div>
      <p>
        <small>{t("stock.labels.permanent_note")}</small>
      </p>
      {readonlyFields.map(([labelKey, value]) => (
        <label>
          {t(labelKey)}
          <input data-select-on-click readonly type="text" value={value} />
        </label>
      ))}
      <div class="table-action-btns">
        {StockLabelPresetIdSchema.options.map((presetId) => (
          <ActionButton href={presetHref(source, id, presetId)}>
            {t("stock.labels.print_one", {
              preset: t(STOCK_LABEL_PRESETS[presetId].labelKey),
            })}
          </ActionButton>
        ))}
        <ActionButton href={presetHref(source, id, DEFAULT_LABEL_PRESET, true)}>
          {t(
            kind === "stock_item"
              ? "stock.labels.print_kit"
              : "stock.labels.print_children",
          )}
        </ActionButton>
      </div>
    </article>
  );
};

/** Printable QR label sheet rendered at `/admin/stock/labels`. */
export const stockLabelSheetPage = ({
  error,
  labels,
  params,
  preset,
  session,
}: {
  error?: string;
  labels: readonly StockLabel[];
  params: URLSearchParams;
  preset: StockLabelPreset;
  session: AdminSession;
}): string => {
  const basePath = adminPath("stockLabels", {});
  return renderAdminPageSpec({
    body: (
      <>
        {error === undefined ? null : <ErrorAlert>{error}</ErrorAlert>}
        <div class="stock-label-toolbar">
          <div class="table-action-btns">
            {StockLabelPresetIdSchema.options.map((presetId) => (
              <a
                aria-current={presetId === preset.id ? "page" : undefined}
                class={presetId === preset.id ? "button primary" : "button"}
                href={labelSheetPresetHref(basePath, params, presetId)}
              >
                {t(STOCK_LABEL_PRESETS[presetId].labelKey)}
              </a>
            ))}
            <button data-print-trigger type="button">
              {t("stock.labels.print")}
            </button>
          </div>
          <p>
            <small>
              {t("stock.labels.count", { count: labels.length })} ·{" "}
              {t(preset.labelKey)}
            </small>
          </p>
        </div>
        {labels.length === 0 ? (
          <p>{t("stock.labels.none")}</p>
        ) : (
          <section class="stock-label-sheet" data-label-preset={preset.id}>
            {labels.map((label) => (
              <article class="stock-label-card">
                <div class="stock-label-qr">
                  <Raw html={label.svg} />
                </div>
                <div class="stock-label-meta">
                  <strong class="stock-label-code">{label.code}</strong>
                  <span class="stock-label-name">{label.name}</span>
                  <small class="stock-label-sub">{labelSubtitle(label)}</small>
                </div>
              </article>
            ))}
          </section>
        )}
      </>
    ),
    route: "stockLabels",
    session,
    title: t("stock.labels.title"),
  });
};

/**
 * Single-record QR label tab panel and printable batch label sheet.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { pageFaultText } from "#shared/param-faults.ts";
import { generateQrSvg } from "#shared/qr.ts";
import {
  DEFAULT_LABEL_PRESET,
  LABELS_PER_PAGE,
  labelPagerSteps,
  labelSheetHref,
  STOCK_LABEL_PRESETS,
  STOCK_LABEL_WORDS,
  type StockLabel,
  type StockLabelFault,
  type StockLabelPage,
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

const faultText = pageFaultText(STOCK_LABEL_WORDS);

type SheetView = {
  readonly basePath: string;
  readonly params: URLSearchParams;
  readonly sheet: StockLabelPage;
};

const PAGER_LINK_KEYS = {
  next: "stock.labels.next",
  prev: "stock.labels.previous",
} as const;

/** The links between the pages of a sheet. A sheet of one page has none. */
const LabelPager = ({
  basePath,
  params,
  sheet,
}: SheetView): JSX.Element | null => {
  const steps = labelPagerSteps(sheet.page, sheet.pageCount);
  if (steps.length === 0) return null;
  return (
    <>
      <nav class="pagination">
        {steps.map(({ page, rel }) =>
          rel === null ? (
            <span>
              {t("stock.labels.page_of", { page, pages: sheet.pageCount })}
            </span>
          ) : (
            <a
              href={labelSheetHref(basePath, params, "page", String(page))}
              rel={rel}
            >
              {t(PAGER_LINK_KEYS[rel])}
            </a>
          ),
        )}
      </nav>
      <p>
        <small>{t("stock.labels.paged_note", { size: LABELS_PER_PAGE })}</small>
      </p>
    </>
  );
};

/** Printable QR label sheet rendered at `/admin/stock/labels`. */
export const stockLabelSheetPage = ({
  fault,
  params,
  session,
  sheet,
}: {
  fault: StockLabelFault | null;
  params: URLSearchParams;
  session: AdminSession;
  sheet: StockLabelPage;
}): string => {
  const basePath = adminPath("stockLabels", {});
  const { labels, preset } = sheet;
  return renderAdminPageSpec({
    body: (
      <>
        {fault === null ? null : <ErrorAlert>{faultText(fault)}</ErrorAlert>}
        <div class="stock-label-toolbar">
          <div class="table-action-btns">
            {StockLabelPresetIdSchema.options.map((presetId) => (
              <a
                aria-current={presetId === preset.id ? "page" : undefined}
                class={presetId === preset.id ? "btn" : "btn outline"}
                href={labelSheetHref(basePath, params, "preset", presetId)}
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
              {t("stock.labels.count", { count: sheet.total })} ·{" "}
              {t(preset.labelKey)}
            </small>
          </p>
          <LabelPager basePath={basePath} params={params} sheet={sheet} />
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

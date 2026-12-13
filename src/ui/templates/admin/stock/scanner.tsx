// effects: pure
/**
 * Admin warehouse QR scanner page (`/admin/stock/scanner`): 4 declared modes
 * (`inspect`, `putaway`, `status`, `audit`), shared camera decoder, and
 * always-available USB/keyboard scan input.
 */

import { t, tWithHoles } from "#i18n";
import { guideOf, navActiveOf } from "#shared/admin-surface/faces.ts";
import { STOCK_SCANNER_JS_PATH } from "#shared/asset-paths.ts";
import { getCurrentCsrfToken } from "#shared/request-context.ts";
import {
  STOCK_ITEM_MACHINE,
  type StockItemEvent,
  StockItemStatusSchema,
} from "#shared/stock/machines.ts";
import {
  STOCK_SCAN_MODES,
  STOCK_SCANNER_WORD_TABLE,
} from "#shared/stock/scanner.ts";
import { guideFooter } from "#templates/admin/guide-footer.tsx";
import { AdminNav } from "#templates/admin/nav.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import { Layout } from "#templates/layout.tsx";
import { type AdminSession, STAFF_ADMIN_LEVELS } from "#types";

const statusEventLabels = (
  events: readonly StockItemEvent[],
): Record<string, string> =>
  Object.fromEntries(
    events.map((event) => [event, t(`stock.item.event.${event}`)]),
  );

const statusLabels = (): Record<string, string> =>
  Object.fromEntries(
    StockItemStatusSchema.options.map((status) => [
      status,
      t(`stock.item_status.${status}`),
    ]),
  );

export const stockScannerPage = ({
  initialQuery,
  session,
}: {
  readonly initialQuery: string;
  readonly session: AdminSession;
}): string => {
  const isStaff = (STAFF_ADMIN_LEVELS as readonly string[]).includes(
    session.adminLevel,
  );
  const selectableEvents = STOCK_ITEM_MACHINE.EventSchema.options.filter(
    (event: StockItemEvent) => isStaff || event !== "retire",
  );

  return String(
    <Layout
      beforeContent={
        <AdminNav
          active={navActiveOf(isStaff ? "stockScanner" : "home")}
          session={session}
        />
      }
      family="admin"
      headExtra={`<meta name="csrf-token" content="${getCurrentCsrfToken()}" /><script src="${STOCK_SCANNER_JS_PATH}" type="module"></script>`}
      title={t("stock.scanner.title")}
    >
      <ProseHeading heading={t("stock.scanner.title")} />

      <article>
        <div
          data-can-edit={isStaff ? "true" : "false"}
          data-event-labels={JSON.stringify(
            statusEventLabels(STOCK_ITEM_MACHINE.EventSchema.options),
          )}
          data-initial-query={initialQuery}
          data-status-labels={JSON.stringify(statusLabels())}
          data-words={JSON.stringify(
            STOCK_SCANNER_WORD_TABLE.translate(tWithHoles),
          )}
          id="stock-scanner-root"
        >
          <div class="btn-group" role="tablist">
            {STOCK_SCAN_MODES.map((mode, index) => (
              <button
                aria-selected={index === 0 ? "true" : "false"}
                class={index === 0 ? "btn" : "btn outline"}
                data-scan-mode={mode}
                role="tab"
                type="button"
              >
                {t(`stock.scanner.mode.${mode}`)}
              </button>
            ))}
          </div>

          <div class="stock-scanner-camera">
            <video
              class="hidden"
              id="stock-scanner-video"
              muted
              playsinline
            ></video>
            <div class="btn-group">
              <button class="btn" id="stock-scanner-camera-start" type="button">
                {t("stock.scanner.start_camera")}
              </button>
              <button
                class="btn hidden outline"
                id="stock-scanner-camera-stop"
                type="button"
              >
                {t("stock.scanner.stop_camera")}
              </button>
            </div>
          </div>

          <form class="inline" id="stock-scanner-form">
            <label for="stock-scanner-input">
              {t("stock.scanner.input_label")}
            </label>
            <div class="btn-group">
              <input
                autocomplete="off"
                id="stock-scanner-input"
                name="q"
                placeholder={t("stock.scanner.input_placeholder")}
                type="text"
                value={initialQuery}
              />
              <button class="btn" id="stock-scanner-submit" type="submit">
                {t("stock.scanner.input_submit")}
              </button>
            </div>
          </form>

          <div class="hidden" id="stock-scanner-putaway-bar">
            <p id="stock-scanner-putaway-target">
              {t("stock.scanner.putaway_need_location")}
            </p>
            <div class="btn-group">
              <label>
                <input
                  checked
                  id="stock-scanner-include-accessories"
                  type="checkbox"
                />{" "}
                {t("stock.scanner.include_accessories")}
              </label>
              <button
                class="btn hidden outline"
                id="stock-scanner-putaway-clear"
                type="button"
              >
                {t("stock.scanner.clear_location")}
              </button>
            </div>
          </div>

          <div class="hidden" id="stock-scanner-status-bar">
            <label for="stock-scanner-event">
              {t("stock.scanner.status_event_label")}
            </label>
            <select id="stock-scanner-event">
              {selectableEvents.map((event) => (
                <option value={event}>{t(`stock.item.event.${event}`)}</option>
              ))}
            </select>
          </div>

          <div class="hidden" id="stock-scanner-audit-bar">
            <p id="stock-scanner-audit-target">
              {t("stock.scanner.audit_need_location")}
            </p>
            <button
              class="btn hidden outline"
              id="stock-scanner-audit-clear"
              type="button"
            >
              {t("stock.scanner.clear_location")}
            </button>
          </div>

          <div
            aria-live="polite"
            class="hidden"
            id="stock-scanner-status"
            role="status"
          ></div>
          <div class="hidden" id="stock-scanner-retry-bar"></div>
          <div class="hidden" id="stock-scanner-ambiguous"></div>
          <div id="stock-scanner-panel"></div>

          <div class="scanner-overlay hidden" id="scanner-confirm">
            <div class="scanner-overlay-backdrop"></div>
            <div class="scanner-overlay-box">
              <p id="scanner-confirm-message"></p>
              <div class="scanner-confirm-actions">
                {(
                  [
                    ["primary", "scanner-confirm-yes", "confirm_yes"],
                    ["secondary", "scanner-confirm-no", "confirm_no"],
                    ["hidden", "scanner-confirm-close", "confirm_no"],
                  ] as const
                ).map(([cls, id, label]) => (
                  <button class={cls} id={id} type="button">
                    {t(`stock.scanner.${label}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </article>
      {guideFooter(guideOf("stockScanner"), session.adminLevel)}
    </Layout>,
  );
};

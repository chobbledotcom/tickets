// effects: pure
/**
 * Admin QR scanner page template
 */

import { t, tWithHoles } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { guideOf, navActiveOf } from "#shared/admin-surface/faces.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { SCANNER_JS_PATH } from "#shared/asset-paths.ts";
import { getCurrentCsrfToken } from "#shared/request-context.ts";
import { SCANNER_WORD_TABLE } from "#shared/scanner-words.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import { guideFooter } from "#templates/admin/guide-footer.tsx";
import { AdminNav } from "#templates/admin/nav.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminGetForm } from "#templates/components/admin-form.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import { Layout } from "#templates/layout.tsx";
import type { AdminSession } from "#types";

/** One door on the doors page: its name and the scanner page that serves it. */
export interface ScannerDoor {
  name: string;
  path: string;
}

/** "1 ticket" or "3 tickets", worded the way the door's messages say it. */
export const ticketCountText = (count: number): string =>
  t(
    count === 1
      ? "admin.scanner.ticket_count_one"
      : "admin.scanner.ticket_count_other",
    { count },
  );

/** One centered overlay above the camera: backdrop, box, and the page's own
 * body. The confirm and the quantity asks share it, so both overlays keep the
 * same skeleton the client script centers. */
const ScannerOverlay = ({
  children,
  name,
}: {
  children: JSX.Element | JSX.Element[];
  name: string;
}): JSX.Element => (
  <div class="scanner-overlay hidden" id={`scanner-${name}`}>
    <div class="scanner-overlay-backdrop"></div>
    <div class="scanner-overlay-box">{children}</div>
  </div>
);

/** One overlay's action button, in the door's accept or plain variant. */
const OverlayButton = (
  id: string,
  label: string,
  variant: "primary" | "secondary" = "secondary",
): JSX.Element => (
  <button class={variant} id={id} type="button">
    {label}
  </button>
);

const OverlayActions = (
  primaryId: string,
  primaryLabel: string,
  cancelId: string,
  cancelLabel: string,
): JSX.Element => (
  <div class="scanner-confirm-actions">
    {OverlayButton(primaryId, primaryLabel, "primary")}
    {OverlayButton(cancelId, cancelLabel)}
  </div>
);

/** The confirm overlay that `showConfirm` of the browser opens. A scanner
 *  page holds one, with its own words on the two answers. */
export const ConfirmOverlay = (
  yesLabel: string,
  noLabel: string,
): JSX.Element =>
  ScannerOverlay({
    children: (
      <>
        <button
          aria-label={t("common.close")}
          id="scanner-confirm-close"
          type="button"
        >
          &times;
        </button>
        <p id="scanner-confirm-message"></p>
        {OverlayActions(
          "scanner-confirm-yes",
          yesLabel,
          "scanner-confirm-no",
          noLabel,
        )}
      </>
    ),
    name: "confirm",
  });

/** Shared labelled text-input group for manual scanner search forms. */
export const ScannerInputField = ({
  children,
  inputAttrs,
  inputId,
  label,
  placeholder,
  wrapperClass,
}: {
  children: Child;
  inputAttrs: Record<string, string | boolean>;
  inputId: string;
  label: string;
  placeholder: string;
  wrapperClass: string;
}): JSX.Element => (
  <>
    <label for={inputId}>{label}</label>
    <div class={wrapperClass}>
      <input
        {...inputAttrs}
        autocomplete="off"
        id={inputId}
        placeholder={placeholder}
        type="text"
      />
      {children}
    </div>
  </>
);

/** The shell all scanner pages wrap: the admin nav over the page's title.
 * The camera pages add their own script through `headExtra`. */
export const scannerShell = (
  session: AdminSession,
  opts: {
    active?: AdminDestinationId;
    headExtra?: string | undefined;
    surface?: AdminSurfaceContext | undefined;
    title: string;
  },
  body: Child,
): string => {
  const surface = opts.surface ?? adminSurfaceContext(session.adminLevel);
  return String(
    <Layout
      beforeContent={
        <AdminNav
          active={navActiveOf(opts.active ?? "home")}
          session={session}
          surface={surface}
        />
      }
      family="admin"
      headExtra={opts.headExtra}
      title={opts.title}
    >
      {body}
    </Layout>,
  );
};

/** The routes one door's page talks to: the scan, its offline list, and
 * its name search. */
export type DoorPaths = { cache: string; scan: string; search: string };

/**
 * Scanner page - camera feed with auto check-in + manual check-in by name.
 * `subject` is the door this page scans for: a listing or a group. A group
 * whose stored door rule checks in every listing passes
 * `checksInEveryListing`, so door staff are warned what one scan will do.
 * `doorCacheKey` is the door's offline cache key, base64url: the device
 * digests a scanned token under it. The cache response never carries it.
 * `scanOperationRetentionDays` is how long the server keeps one queued
 * check-in's delivery record. The client sends no queued check-in older.
 */
export const adminScannerPage = (
  subject: { name: string },
  paths: DoorPaths,
  session: AdminSession,
  checksInEveryListing = false,
  doorCacheKey: string,
  scanOperationRetentionDays: number,
): string => {
  const surface = adminSurfaceContext(session.adminLevel);
  return scannerShell(
    session,
    {
      headExtra: `<meta name="csrf-token" content="${getCurrentCsrfToken()}" /><script src="${SCANNER_JS_PATH}" type="module"></script>`,
      surface,
      title: t("admin.scanner.title", { name: subject.name }),
    },
    <>
      <ProseHeading heading={t("admin.scanner.heading")} />

      <article>
        <div
          data-door-cache-key={doorCacheKey}
          data-scan-cache-path={paths.cache}
          data-scan-operation-retention-days={String(
            scanOperationRetentionDays,
          )}
          data-scan-path={paths.scan}
          data-scan-search-path={paths.search}
          data-words={JSON.stringify(SCANNER_WORD_TABLE.translate(tWithHoles))}
          id="scanner-container"
        >
          <aside class="hidden" id="scanner-offline-banner" role="status">
            <p id="scanner-offline-banner-text"></p>
          </aside>
          <video class="hidden" id="scanner-video" muted playsinline></video>
          <div class="hidden" id="scanner-status"></div>
          <div class="hidden" id="scanner-queue">
            <p aria-live="polite" id="scanner-queue-summary"></p>
            <ul id="scanner-queue-items"></ul>
          </div>
          {ConfirmOverlay(t("common.yes"), t("common.no"))}
          {ScannerOverlay({
            children: (
              <>
                <p id="scanner-quantity-message"></p>
                <label for="scanner-quantity-select">
                  {t("admin.scanner.quantity_label")}
                </label>
                <select id="scanner-quantity-select"></select>
                {OverlayActions(
                  "scanner-quantity-confirm",
                  t("admin.scanner.check_in"),
                  "scanner-quantity-cancel",
                  t("common.cancel"),
                )}
              </>
            ),
            name: "quantity",
          })}
        </div>

        <button id="scanner-start" type="button">
          {t("admin.scanner.start_camera")}
        </button>
        <button
          aria-pressed="false"
          class="link-button muted"
          id="scanner-offline-toggle"
          type="button"
        >
          {t("admin.scanner.offline_mode")}
        </button>
        <p class="muted hidden" id="scanner-offline-progress" role="status"></p>
      </article>

      {checksInEveryListing ? (
        <article>
          <aside role="alert">
            <p>{t("admin.scanner.scan_checks_in_all_listings_warning")}</p>
          </aside>
        </article>
      ) : undefined}

      <article>
        <h2>{t("admin.scanner.manual_checkin")}</h2>
        <AdminGetForm id="manual-checkin" layout="inline">
          <ScannerInputField
            inputAttrs={{
              "aria-autocomplete": "list",
              "aria-controls": "ticket-options",
              "aria-expanded": "false",
              required: true,
              role: "combobox",
            }}
            inputId="manual-checkin-input"
            label={t("admin.scanner.search_label")}
            placeholder={t("admin.scanner.search_placeholder")}
            wrapperClass="combobox"
          >
            <div
              class="combobox-list hidden"
              id="ticket-options"
              role="listbox"
            ></div>
          </ScannerInputField>
          <div class="hidden" id="manual-checkin-status"></div>
          <SubmitButton icon="search" id="manual-checkin-submit">
            {t("admin.scanner.search_button")}
          </SubmitButton>
        </AdminGetForm>
      </article>
      {guideFooter(guideOf("listingScanner"), surface)}
    </>,
  );
};

/** One section of the doors page, or nothing when that kind of door has no
 *  doors. An empty heading promises a link that is not there. */
const doorsSection = (
  heading: string,
  doors: ScannerDoor[],
): JSX.Element | null =>
  doors.length === 0 ? null : (
    <article>
      <h2>{heading}</h2>
      <ul>
        {doors.map((door) => (
          <li>
            <a href={door.path}>{door.name}</a>
          </li>
        ))}
      </ul>
    </article>
  );

/** The doors page — a scanner login's landing page. It lists every door the
 *  role can work, so the person at the door can find tonight's scanner without
 *  asking for a link. */
export const adminScannerDoorsPage = (
  session: AdminSession,
  doors: {
    groupDoors: ScannerDoor[];
    listingDoors: ScannerDoor[];
    warehouseEnabled?: boolean;
  },
): string => {
  const warehouseDoors: ScannerDoor[] = doors.warehouseEnabled
    ? [
        {
          name: t("stock.scanner.title"),
          path: adminPath("stockScanner", {}),
        },
      ]
    : [];
  const empty =
    doors.groupDoors.length === 0 &&
    doors.listingDoors.length === 0 &&
    warehouseDoors.length === 0;
  return scannerShell(
    session,
    { title: t("admin.scanner.doors_title") },
    <>
      <ProseHeading heading={t("admin.scanner.doors_heading")}>
        <p>{t("admin.scanner.doors_intro")}</p>
      </ProseHeading>
      {empty ? (
        <article>
          <div class="prose">
            <p>{t("admin.scanner.doors_empty")}</p>
          </div>
        </article>
      ) : (
        <>
          {doorsSection(t("terms.listings"), doors.listingDoors)}
          {doorsSection(t("terms.groups"), doors.groupDoors)}
          {doorsSection(t("nav.warehouse"), warehouseDoors)}
        </>
      )}
    </>,
  );
};

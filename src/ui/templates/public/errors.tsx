import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { isoToTag } from "#shared/build-tag.ts";
import { getRenewalUrl, isUpdateInProgress } from "#shared/read-only-mode.ts";
import { getEffectiveBuildTimestamp } from "#shared/update.ts";
import {
  notActivatedPageMeta,
  updateBuildTagMeta,
  updatePageMeta,
} from "#shared/update-page-markers.ts";
import {
  ProseHeading,
  RawParagraph,
} from "#templates/components/prose-heading.tsx";
import { Layout } from "#templates/layout.tsx";
import { messagePublicPage, simplePublicPage } from "./prose-page.tsx";

/**
 * Curried error-page factory. The temporary/database-busy/migration/
 * not-activated pages share the one prose-heading shape; this captures it so
 * the four pages only declare their differences (head style, title/heading
 * keys, body).
 */
const errorPage =
  (titleKey: string, headingKey: string, headExtra: string) =>
  (body: Child): string =>
    String(
      <Layout family="system" headExtra={headExtra} title={t(titleKey)}>
        <ProseHeading heading={t(headingKey)}>{body}</ProseHeading>
      </Layout>,
    );

/**
 * Not found page
 */
export const notFoundPage = (): string =>
  String(
    <Layout family="system" title={t("public.not_found.title")}>
      <h1>{t("public.not_found.heading")}</h1>
    </Layout>,
  );

/** The QR error page's fallback link. A null slug renders no dead link. */
const qrBookBookingLink = (slug: string | null): JSX.Element | false =>
  slug !== null && (
    <p>
      <a href={`/ticket/${escapeHtml(slug)}`}>
        {t("public.qr_book_error.booking_link")}
      </a>
    </p>
  );

/** Shared renderer for a QR-book error page: a titled/headed simple page whose
 *  body is one `<p>` (the explanation) followed by the fallback booking link
 *  when the listing has a standalone page. Both the token-error and the
 *  checkout-error pages render through this, so their body markup exists once.
 *  A null slug means the listing has no standalone page. */
const qrBookPage = (
  titleKey: string,
  headingKey: string,
  body: Child,
  slug: string | null,
): string =>
  simplePublicPage(
    t(titleKey),
    t(headingKey),
  )(
    <>
      <p>{body}</p>
      {qrBookBookingLink(slug)}
    </>,
  );

/**
 * QR booking link error page shown when a signed link is invalid or expired.
 * Includes a fallback link only when the listing has a standalone page.
 */
export const qrBookErrorPage = (slug: string | null): string =>
  qrBookPage(
    "public.qr_book_error.title",
    "public.qr_book_error.heading",
    t("public.qr_book_error.message"),
    slug,
  );

/**
 * Error page shown when a QR direct-to-checkout booking could not start its
 * payment session: the provider refused the booking (HTTP 400, with the
 * provider's own message) or the session could not be created (HTTP 500, with
 * a generic "try again" message). The payment flow supplies the message and
 * status; the page offers the same fallback booking link as the token-error
 * page, since a listing that can skip straight to checkout always has a
 * standalone /ticket/<slug> page to fall back to.
 */
export const qrBookCheckoutErrorPage = (
  slug: string,
  message: string,
): string =>
  qrBookPage(
    "public.qr_book_checkout_error.title",
    "public.qr_book_checkout_error.heading",
    message,
    slug,
  );

/**
 * Rate limit page shown on 429 responses for token URLs
 */
export const rateLimitedPage = messagePublicPage(
  "public.rate_limited.title",
  "public.rate_limited.heading",
  "public.rate_limited.message",
);

/**
 * Inline styles for error dialog pages — self-contained so the page renders
 * correctly even when the database or CDN assets are unavailable
 */
const ERROR_DIALOG_STYLE = `<style>
body{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;background:#f8fafc;color:#0f172a}
main{max-width:36rem;margin:18vh auto 0;padding:0 1.5rem}
h1{font-size:1.875rem;line-height:1.2;margin:0 0 .75rem}
p{line-height:1.5;margin:.75rem 0}
a{color:#0369a1}
</style>`;

/** Seconds between auto-refreshes of the temporary error pages. The
 * Retry-After header on their 503 responses matches. */
export const TEMPORARY_ERROR_REFRESH_SECONDS = 2;
const TEMPORARY_ERROR_HEAD = `<meta http-equiv="refresh" content="${TEMPORARY_ERROR_REFRESH_SECONDS}" />
${ERROR_DIALOG_STYLE}`;

export const temporaryErrorPage = (autoRefresh: boolean): string =>
  errorPage(
    "public.temporary_error.title",
    "public.temporary_error.heading",
    autoRefresh ? TEMPORARY_ERROR_HEAD : ERROR_DIALOG_STYLE,
  )(
    <>
      <p>
        {autoRefresh
          ? t("public.temporary_error.message")
          : t("public.temporary_error.message_manual")}
      </p>
      <p>
        <small>
          Check{" "}
          <strong>
            <a href="https://status.bunny.net/">status.bunny.net</a>
          </strong>
        </small>
      </p>
    </>,
  );

/**
 * Shown when a write could not acquire a database lock after retrying — the
 * database is momentarily too busy.
 *
 * `autoRefresh` is only safe for idempotent requests (GET/HEAD): the meta
 * refresh reloads the URL as a GET, which for a POST would drop the submitted
 * form body without replaying the write. So for non-idempotent methods we skip
 * the refresh and ask the user to go back and resubmit instead.
 */
export const databaseBusyPage = (autoRefresh: boolean): string =>
  errorPage(
    "public.database_busy.title",
    "public.database_busy.heading",
    autoRefresh ? TEMPORARY_ERROR_HEAD : ERROR_DIALOG_STYLE,
  )(
    <p>
      {autoRefresh
        ? t("public.database_busy.message")
        : t("public.database_busy.message_manual")}
    </p>,
  );

/**
 * Shown while another isolate is running a database migration (including its
 * pre-migration backup). Auto-refreshes like the temporary error page, but
 * with a reassuring message so the user knows work is happening rather than
 * seeing a generic error. The backup can take a few seconds on larger
 * databases, so refresh a little slower than the temporary error page.
 */
/** Seconds between auto-refreshes of the migration page. The Retry-After
 * header on its 503 response matches. */
export const MIGRATION_IN_PROGRESS_REFRESH_SECONDS = 5;
const MIGRATION_IN_PROGRESS_HEAD = `<meta http-equiv="refresh" content="${MIGRATION_IN_PROGRESS_REFRESH_SECONDS}" />
${ERROR_DIALOG_STYLE}`;

export const migrationInProgressPage = (): string =>
  errorPage(
    "public.migration_in_progress.title",
    "public.migration_in_progress.heading",
    MIGRATION_IN_PROGRESS_HEAD,
  )(<RawParagraph html={t("public.migration_in_progress.message")} />);

/**
 * Shown on non-setup routes when the site's database has not been set up
 * yet. No auto-refresh: retrying cannot succeed until someone completes
 * /setup, so an endlessly reloading error page would just be confusing.
 */
export const siteNotActivatedPage = (): string =>
  errorPage(
    "public.not_activated.title",
    "public.not_activated.heading",
    `${notActivatedPageMeta()}${ERROR_DIALOG_STYLE}`,
  )(<p>{t("public.not_activated.message")}</p>);

/**
 * Read-only mode page. While an update runs (UPDATE_IN_PROGRESS set), the
 * page shows the update message. The renewal link then stays off, because a
 * renewal is a blocked write in that window.
 */
export const readOnlyPage = (): string => {
  const updating = isUpdateInProgress();
  const renewalUrl = updating ? null : getRenewalUrl();
  // The tag names this build for a deploy's post-update wait. A build with
  // no timestamp (development) reports no tag.
  const buildTimestamp = getEffectiveBuildTimestamp();
  const buildTag = buildTimestamp === "" ? null : isoToTag(buildTimestamp);
  return String(
    <Layout
      family="public"
      headExtra={`${updatePageMeta(updating ? "active" : "supported")}${buildTag === null ? "" : updateBuildTagMeta(buildTag)}`}
      title={t(
        updating ? "public.update_in_progress.title" : "public.read_only.title",
      )}
    >
      <p>
        {t(
          updating
            ? "public.update_in_progress.message"
            : "public.read_only.message",
        )}
        {renewalUrl && (
          <Raw
            html={` <a href="${escapeHtml(renewalUrl)}">${t(
              "public.read_only.renew_now",
            )}</a>`}
          />
        )}
      </p>
    </Layout>,
  );
};

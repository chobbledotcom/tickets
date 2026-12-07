// effects: pure
/**
 * Base layout and common template utilities
 */

import { settingsRead } from "#db/settings/read.ts";
import { type Child, Raw, SafeHtml } from "#jsx/jsx-runtime.ts";
import {
  CSS_PATH,
  IFRAME_RESIZER_CHILD_JS_PATH,
  JS_PATH,
} from "#shared/asset-paths.ts";
import { demoBanner, isDemoMode } from "#shared/demo/mode.ts";
import { flashConsumed } from "#shared/flash-context.ts";
import { requestFlash } from "#shared/forms/flash.tsx";
import { getImageProxyUrl } from "#shared/image-proxy-url.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import { promotionLink } from "#shared/promotion.ts";
import { getIframeMode } from "#shared/request-context.ts";
import { renderAdminFooter } from "#templates/admin/footer.tsx";
import { PageRegions } from "#templates/components/page-structure.tsx";
import type { PageFamily } from "#templates/page-family.ts";
import type { Theme } from "#types";

interface LayoutProps {
  /** Page parts that must stay directly inside main, such as the navigation
   * sidebar and its notices. */
  beforeContent?: Child;
  bodyClass?: string | undefined;
  children?: Child;
  /** Stable page identity/custom-CSS hook added to the content region stack. */
  contentClassName?: string | undefined;
  /** Which surface the page belongs to. Site-wide Custom CSS targets it
   * through `body[data-page-family]`. */
  family: PageFamily;
  headExtra?: string | undefined;
  /** Marks the page when no image storage is configured, so the markdown
   * editor's image control renders inert. The admin shell supplies it: the
   * storage module must stay off this generic layout's static import graph. */
  imageStorageOff?: boolean;
  theme?: Theme;
  title: string;
}

const PromotionCredit = (): JSX.Element => {
  const { href, label } = promotionLink();
  return (
    <small>
      <a href={href} rel="noreferrer">
        {label}
      </a>
    </small>
  );
};

const siteFooter = (family: PageFamily): Child => {
  if (family === "admin" || getIframeMode()) return null;
  const text = settingsRead.siteFooter;
  const promote =
    family === "public" &&
    settingsRead.promoteChobbleTickets &&
    settingsRead.features.site;
  if (!text && !promote) return null;
  return (
    <footer class="site-footer">
      {text && <Raw html={renderMarkdown(text)} />}
      {promote && <PromotionCredit />}
    </footer>
  );
};

/**
 * Wrap content in MVP.css semantic HTML layout
 */
export const Layout = ({
  title,
  beforeContent,
  bodyClass,
  headExtra,
  children,
  contentClassName,
  family,
  imageStorageOff,
  theme,
}: LayoutProps): SafeHtml => {
  const resolvedTheme = theme ?? settingsRead.theme;
  const headerImage = settingsRead.headerImageUrl;

  return new SafeHtml(
    "<!DOCTYPE html>" +
    (
      <html
        data-image-storage={imageStorageOff ? "off" : undefined}
        data-theme={resolvedTheme}
        data-underline-links={settingsRead.underlineLinks}
        lang="en"
      >
        <head>
          <meta charset="UTF-8" />
          <meta
            content="width=device-width, initial-scale=1.0"
            name="viewport"
          />
          <title>{title}</title>
          <link href={CSS_PATH} rel="stylesheet" />
          {/* Operator-supplied custom CSS, served from the cached /custom.css
              route. Cache-busted by the settings version (bumped on every
              settings write) so the immutable response refreshes after an edit
              without reading the setting on every render. */}
          <link
            href={`/custom.css?v=${settingsRead.version}`}
            rel="stylesheet"
          />
          {headExtra && <Raw html={headExtra} />}
        </head>
        <body class={bodyClass || undefined} data-page-family={family}>
          <a class="skip-nav" href="#main-content">
            Skip to content
          </a>
          {isDemoMode() && <Raw html={demoBanner()} />}
          <main id="main-content" tabindex="-1">
            {/* No header image in iframe embed mode: the host page already
                carries its own branding, and the image request only
                duplicates it. */}
            {headerImage && !getIframeMode() && (
              <img
                alt=""
                class="header-image"
                src={getImageProxyUrl(headerImage)}
              />
            )}
            {/* Backstop: render the request's flash here unless the page already
                did (a targeted CsrfForm or an inline banner marked it consumed).
                Evaluated after `children`, so the consumed flag is already set.
                This is why no page needs to thread flash.success/error to be
                shown. Placing it once, structurally, removes the whole class
                of "handler set the cookie but the page dropped it" bug. */}
            {!flashConsumed() && requestFlash()}
            {beforeContent}
            <PageRegions className={contentClassName}>{children}</PageRegions>
          </main>
          {siteFooter(family)}
          {bodyClass?.includes("iframe") && (
            <script src={IFRAME_RESIZER_CHILD_JS_PATH}></script>
          )}
          <script defer src={JS_PATH}></script>
          <Raw html={renderAdminFooter()} />
        </body>
      </html>
    ),
  );
};

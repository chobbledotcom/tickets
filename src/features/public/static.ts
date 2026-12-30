/**
 * Static routes - health check and assets (always available)
 */

import { handleHealthCheck } from "#features/api/health.ts";
import {
  handleAdminJs,
  handleContactJs,
  handleEmbedJs,
  handleFavicon,
  handleIcons,
  handleIframeResizerChildJs,
  handleIframeResizerParentJs,
  handleLogisticsMapCss,
  handleLogisticsMapJs,
  handleMarkdownEditorJs,
  handleScannerJs,
  handleScannerSwJs,
  handleStockScannerJs,
  handleStyleCss,
} from "#features/app/assets.ts";
import { handleLocalGuideVideo } from "#features/guide/local-videos.ts";
import { createRouter, defineRoutes } from "#features/http/router.ts";
import { handleRobotsTxt } from "#features/public/robots-txt.ts";
import { handleSitemapXml } from "#features/public/sitemap.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";

/** Static routes definition */
/* jscpd:ignore-start -- declarative static route table */
const staticRoutes = defineRoutes({
  "GET /admin.js": handleAdminJs,
  "GET /admin/scanner-sw.js": handleScannerSwJs,
  "GET /contact.js": handleContactJs,
  "GET /embed.js": handleEmbedJs,
  "GET /favicon.ico": handleFavicon,
  "GET /guide-videos/:slug": handleLocalGuideVideo,
  "GET /health": handleHealthCheck,
  "GET /icons.svg": handleIcons,
  "GET /iframe-resizer-child.js": handleIframeResizerChildJs,
  "GET /iframe-resizer-parent.js": handleIframeResizerParentJs,
  "GET /logistics-map.css": handleLogisticsMapCss,
  "GET /logistics-map.js": handleLogisticsMapJs,
  "GET /markdown-editor.js": handleMarkdownEditorJs,
  "GET /robots.txt": handleRobotsTxt,
  "GET /scanner.js": handleScannerJs,
  [PUBLIC_PAGES.sitemap.get]: handleSitemapXml,
  "GET /stock-scanner.js": handleStockScannerJs,
  "GET /style.css": handleStyleCss,
});
/* jscpd:ignore-end */

/** Route static asset requests */
export const routeStatic = createRouter(staticRoutes);

/**
 * Markdown preview endpoint.
 *
 * POST /admin/markdown-preview renders a markdown body to safe HTML for the
 * preview dialog. Content roles (owner/manager/editor) can open it, because
 * editors edit markdown fields on listings and site pages. The form
 * gate adds CSRF protection, so the rendered fragment cannot be triggered
 * cross-site.
 */

import { addPageImageUrls } from "#db/image-urls.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { htmlResponse } from "#features/http/response.ts";
import { guardedDestinationRoutes } from "#features/http/route-gates.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { renderPageMarkdown } from "#shared/markdown/index.ts";

export const adminHandlers = defineAdminRoutes({
  ...guardedDestinationRoutes({
    markdownPreview: {
      post:
        ({ formGuard }) =>
        (request) =>
          formGuard(request, async (_session, form) => {
            const content = form.getString("content");
            if (content.length > MAX_TEXTAREA_LENGTH) {
              return htmlResponse("Content too long", 413);
            }
            // The lookup fills the request's page-image slot first, so an img#N
            // reference in the buffer renders the image's URL.
            await addPageImageUrls([content]);
            return htmlResponse(renderPageMarkdown(content));
          }),
    },
  }),
});

/**
 * Markdown preview endpoint.
 *
 * POST /admin/markdown-preview renders a markdown body to safe HTML for the
 * preview dialog. Content roles (owner/manager/editor) can open it, because
 * editors edit markdown fields on listings and site pages. The withAuth form
 * gate adds CSRF protection, so the rendered fragment cannot be triggered
 * cross-site.
 */

import { addPageImageUrls } from "#db/image-urls.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { CONTENT_FORM, withAuth } from "#features/auth.ts";
import { htmlResponse } from "#features/response.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { renderPageMarkdown } from "#shared/markdown.ts";

const handleMarkdownPreviewPost = (request: Request): Promise<Response> =>
  withAuth(request, CONTENT_FORM, async (_session, form) => {
    const content = form.getString("content");
    if (content.length > MAX_TEXTAREA_LENGTH) {
      return htmlResponse("Content too long", 413);
    }
    // The lookup fills the request's page-image slot first, so an img#N
    // reference in the buffer renders the image's URL.
    await addPageImageUrls([content]);
    return htmlResponse(renderPageMarkdown(content));
  });

export const adminHandlers = defineAdminRoutes({
  "POST /admin/markdown-preview": handleMarkdownPreviewPost,
});

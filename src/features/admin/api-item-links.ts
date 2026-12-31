/**
 * Admin JSON API route table for item link options.
 */

import { readPart } from "#db/fill-together.ts";
import { withAuth } from "#features/auth/index.ts";
import { jsonResponse } from "#features/http/response.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { itemLinkOptionsPart } from "#shared/item-links/options.ts";
import { ADMIN_API_MOUNT } from "./api-mount.ts";

const handleItemLinks: RouteHandlerFn = (request) =>
  withAuth(request, ADMIN_API_MOUNT, async (session) =>
    jsonResponse({
      "item-links": await readPart(itemLinkOptionsPart(session.adminLevel)),
    }),
  );

export const apiHandlers: Record<string, RouteHandlerFn> = {
  "GET /api/admin/item-links": handleItemLinks,
};

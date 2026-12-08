/** The example bodies of the redirects resource (owner only). */

import type { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";

const ADMIN_API_EXAMPLE_REDIRECT = {
  from_path: "/old-page",
  id: 3,
  to_url: "/new-page",
} satisfies { id: number } & ApiBody<
  typeof ADMIN_API_RESOURCES.redirects.createBodySchema
>;

export const REDIRECT_DOCS = {
  createBody: {
    from_path: "/old-page",
    to_url: "/new-page",
  } satisfies ApiBody<typeof ADMIN_API_RESOURCES.redirects.createBodySchema>,
  deleteBody: { confirm_identifier: "/old-page" } satisfies DeleteBody,
  example: ADMIN_API_EXAMPLE_REDIRECT,
  // A redirect is never edited, so no update route is documented.
  updateBody: {},
};

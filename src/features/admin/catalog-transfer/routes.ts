import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import type { TypedRouteHandler } from "#routes/router.ts";

/**
 * Admin routes for catalog import/export.
 *
 * Export: download one listing or group as a JSON blob (see schema.ts).
 * Import: upload such a blob to create a new listing or group. All routes are
 * content-gated (owner/manager/editor — the same roles that create listings and
 * groups).
 */

import { logActivity } from "#db/activity-log.ts";
import { t } from "#i18n";
import {
  type ContentRecordLoad,
  contentRecordPage,
} from "#routes/admin/content-record.ts";
import { contentMultipartRoute, contentPage } from "#routes/auth.ts";
import { requireUploadedFile } from "#routes/csrf.ts";
import {
  downloadResponse,
  encodeBody,
  errorRedirect,
  redirect,
} from "#routes/response.ts";
import type {
  GroupTransfer,
  ListingTransfer,
} from "#shared/catalog-transfer/schema.ts";
import { isDemoMode } from "#shared/demo/mode.ts";
import { readJson } from "#shared/read-json.ts";
import { slugify } from "#shared/slug.ts";
import { adminCatalogImportPage } from "#templates/admin/catalog-transfer.tsx";
import { CatalogExportError, exportGroup, exportListing } from "./export.ts";
import { importCatalog } from "./import.ts";

const IMPORT_PATH = "/admin/catalog/import";

/** Build a JSON file download response. */
const jsonDownload = (data: unknown, filename: string): Response =>
  downloadResponse(
    encodeBody(JSON.stringify(data, null, 2)),
    filename,
    "application/json; charset=utf-8",
  );

const catalogFilename = (kind: string, name: string): string =>
  `${kind}-${slugify(name) || kind}.json`;

/** Content-gated export download: load the blob by id (404 when absent) and
 * stream it as a named JSON attachment. `load` receives the session so an
 * export can apply role policy (for example, hide editor-forbidden columns).
 * Shared by both entity kinds. */
const downloadExport = <T>(
  request: Request,
  id: number,
  load: ContentRecordLoad<T | CatalogExportError>,
  kind: string,
  nameOf: (blob: T) => string,
): Promise<Response> =>
  contentRecordPage<T | CatalogExportError>(request, id, load, async (blob) =>
    // A row created through the JSON API can hold a value the transfer
    // format rejects, for example an unrecognised bookable day. Surface
    // that as an operator-facing 422 rather than a raw 500.
    blob instanceof CatalogExportError
      ? new Response(blob.message, {
          headers: { "content-type": "text/plain; charset=utf-8" },
          status: 422,
        })
      : jsonDownload(blob, catalogFilename(kind, nameOf(blob))),
  );

const handleListingExport: TypedRouteHandler<
  "GET /admin/listing/:id/export.json"
> = (request, { id }) =>
  downloadExport<ListingTransfer>(
    request,
    id,
    (listingId, session) => exportListing(listingId, session.adminLevel),
    "listing",
    (b) => b.listing.name,
  );

const handleGroupExport: TypedRouteHandler<
  "GET /admin/groups/:id/export.json"
> = (request, { id }) =>
  downloadExport<GroupTransfer>(
    request,
    id,
    (groupId) => exportGroup(groupId),
    "group",
    (b) => b.group.name,
  );

const handleImportGet: TypedRouteHandler<"GET /admin/catalog/import"> =
  contentPage((session, _request, flash) =>
    adminCatalogImportPage(session, flash.error, flash.success),
  );

const handleImportPost: TypedRouteHandler<"POST /admin/catalog/import"> =
  contentMultipartRoute(async (session, formData) => {
    // The interactive create paths scrub demo-mapped fields, and clear
    // webhook URLs, as they parse the form. A raw import blob bypasses all
    // of that. Disable catalog import entirely in demo mode rather than
    // persist arbitrary names, descriptions, locations, or an external
    // webhook into a public demo.
    if (isDemoMode()) {
      return errorRedirect(
        IMPORT_PATH,
        t("catalog_transfer.demo_disabled"),
        undefined,
        403,
      );
    }
    const file = requireUploadedFile(formData, "catalogFile", () =>
      errorRedirect(IMPORT_PATH, t("catalog_transfer.no_file")),
    );
    if (file instanceof Response) return file;

    const parsed = await readJson(async () => JSON.parse(await file.text()));
    if (!parsed.ok) {
      return errorRedirect(IMPORT_PATH, t("catalog_transfer.invalid_json"));
    }

    const result = await importCatalog(parsed.value, session.adminLevel);
    if (!result.ok)
      return errorRedirect(IMPORT_PATH, result.error, undefined, result.status);
    const imported = result.value;

    if (imported.kind === "bundle") {
      await logActivity(
        `Bundle import: ${imported.listings} listings and ${imported.groups} groups created`,
      );
      return redirect(
        "/admin/listings",
        t("catalog_transfer.imported_bundle", {
          groups: imported.groups,
          listings: imported.listings,
        }),
        true,
      );
    }
    if (imported.kind === "listing") {
      await logActivity(`Listing '${imported.name}' imported`, imported.id);
      return redirect(
        "/admin/listings",
        t("catalog_transfer.imported_listing", { name: imported.name }),
        true,
      );
    }
    await logActivity(`Group '${imported.name}' imported`);
    return redirect(
      "/admin/groups",
      t("catalog_transfer.imported_group", { name: imported.name }),
      true,
    );
  });

/** Catalog import/export routes. */
export const adminHandlers = defineAdminRoutes({
  "GET /admin/catalog/import": handleImportGet,
  "GET /admin/groups/:id/export.json": handleGroupExport,
  "GET /admin/listing/:id/export.json": handleListingExport,
  "POST /admin/catalog/import": handleImportPost,
});

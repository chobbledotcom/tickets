/**
 * Test helpers for catalog import results. `importCatalog` answers either one
 * created entity or a bundle's created counts; most tests import one entity,
 * so they narrow with {@link requireEntityImport} instead of asserting the
 * union's shape by hand.
 */

import { assert } from "@std/assert";
import { requireListingWithCount } from "#db/listings/records.ts";
import { loadCatalogNameIndex } from "#db/name-registry.ts";
import type { ImportedBundle } from "#features/catalog-transfer/bundle-plan.ts";
import {
  CatalogExportError,
  exportListing,
} from "#features/catalog-transfer/export.ts";
import { importCatalog } from "#features/catalog-transfer/import.ts";
import type { ImportedEntity } from "#features/catalog-transfer/import-listing.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { type Result, requireSuccess } from "#shared/result.ts";
import { withAdminRole, withOwnerRole } from "#test-utils/admin-page-test.ts";
import { adminMultipartPost } from "#test-utils/session.ts";
import type { AdminLevel, ListingWithCount } from "#types";

/** Send the catalog import form with the selected file, or with no file. */
export const importFile = async (file?: {
  data: string;
  name: string;
}): Promise<Response> => {
  const { response } = await adminMultipartPost(
    "/admin/catalog/import",
    {},
    file && {
      contentType: "application/json",
      data: new TextEncoder().encode(file.data),
      fieldName: "catalogFile",
      name: file.name,
    },
  );
  return response;
};

export const importUpload = (blob: unknown): Promise<Response> =>
  importFile({ data: JSON.stringify(blob), name: "catalog.json" });

/** Unwrap a successful export, failing if it returned null or an
 * (unexpected-in-these-tests) {@link CatalogExportError}. */
export const unwrapExport = <T>(blob: T | CatalogExportError | null): T => {
  assert(
    !(blob instanceof CatalogExportError),
    "export returned CatalogExportError",
  );
  return requireValue(blob as T | null, "export returned null");
};

/** Unwrap a successful import of ONE listing or group. A bundle import —
 * which reports counts instead of one entity — fails the test. */
export const requireEntityImport = (
  result: Result<ImportedEntity | ImportedBundle>,
): ImportedEntity => {
  const imported = requireSuccess(result);
  assert(
    imported.kind !== "bundle",
    "Expected one imported listing or group, got a bundle",
  );
  return imported;
};

/** Unwrap a successful BUNDLE import. A one-entity import fails the test. */
export const requireBundleImport = (
  result: Result<ImportedEntity | ImportedBundle>,
): ImportedBundle => {
  const imported = requireSuccess(result);
  assert(
    imported.kind === "bundle",
    "Expected a bundle import with created counts",
  );
  return imported;
};

const storedCatalogIdOf =
  (kind: "group" | "listing") =>
  async (name: string): Promise<number> => {
    const index = await loadCatalogNameIndex();
    const ids = requireValue(
      index[kind].get(name.trim().toLowerCase()),
      `no ${kind} named ${name}`,
    );
    return firstOf(ids, `no ${kind} named ${name}`)[0];
  };

/** The id of the one stored listing the name index resolves. */
export const storedListingIdOf = storedCatalogIdOf("listing");

/** The id of the one stored group the name index resolves. */
export const storedGroupIdOf = storedCatalogIdOf("group");

/** Export a listing inside an owner admin surface scope. */
export const exportListingAsOwner = (id: number) =>
  withOwnerRole(() => exportListing(id));

/** Import a catalog blob inside an admin surface scope for the given role. */
export const importCatalogAs = (adminLevel: AdminLevel, blob: unknown) =>
  withAdminRole(adminLevel, () => importCatalog(blob));

/** Import a catalog blob inside an owner admin surface scope. */
export const importCatalogAsOwner = (blob: unknown) =>
  withOwnerRole(() => importCatalog(blob));

/** The stored row of the one listing an import created. */
export const importedListing = async (
  blob: unknown,
  adminLevel: AdminLevel = "owner",
): Promise<ListingWithCount> =>
  requireListingWithCount(
    requireEntityImport(
      await withAdminRole(adminLevel, () => importCatalog(blob)),
    ).id,
  );

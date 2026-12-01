/**
 * Admin "import a listing or group" page — a single upload form that accepts
 * a JSON blob exported from this or another site. The blob's `kind` decides
 * whether a listing or a group is created.
 */

import { t } from "#i18n";
import { flashFormPage } from "#templates/admin/admin-page.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";

export const adminCatalogImportPage = flashFormPage(
  "catalog_transfer.page_title",
  "/admin/listings",
  () => (
    <>
      <ProseHeading heading={t("catalog_transfer.heading")}>
        <p>{t("catalog_transfer.description")}</p>
      </ProseHeading>
      <SaveForm
        action="/admin/catalog/import"
        enctype="multipart/form-data"
        id="catalog-import"
        submitLabel={t("catalog_transfer.upload_button")}
      >
        <label>
          {t("catalog_transfer.file_label")}
          <input
            accept=".json,application/json"
            name="catalogFile"
            required
            type="file"
          />
        </label>
      </SaveForm>
    </>
  ),
  "import-export",
);

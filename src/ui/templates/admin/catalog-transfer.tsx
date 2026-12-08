// effects: pure
/**
 * Admin "import a listing or group" page — a single upload form that accepts
 * a JSON blob exported from this or another site. The blob's `kind` decides
 * whether a listing or a group is created.
 */

import { t } from "#i18n";
import {
  type FlashPageRenderer,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";

export const adminCatalogImportPage: FlashPageRenderer = (
  session,
  error,
  success,
) =>
  renderAdminPageSpec({
    body: (
      <AdminSaveForm
        action="/admin/catalog/import"
        enctype="multipart/form-data"
        id="catalog-import"
        legend={t("catalog_transfer.heading")}
        submitLabel={t("catalog_transfer.upload_button")}
      >
        <p>{t("catalog_transfer.description")}</p>
        <label>
          {t("catalog_transfer.file_label")}
          <input
            accept=".json,application/json"
            name="catalogFile"
            required
            type="file"
          />
        </label>
      </AdminSaveForm>
    ),
    flash: { error, success },
    guide: true,
    route: "catalogImport",
    session,
    title: t("catalog_transfer.page_title"),
  });

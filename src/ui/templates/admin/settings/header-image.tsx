// effects: pure
/**
 * Header Image form for settings
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { formatBytes } from "#shared/format-units.ts";
import { getImageProxyUrl } from "#shared/image-proxy-url.ts";
import { IMAGE_UPLOAD_ACCEPT } from "#shared/images/formats.ts";
import { MAX_IMAGE_SIZE } from "#shared/limits.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import type { SettingsPageState } from "#templates/admin/settings/state.ts";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";
import { SettingsSection } from "#templates/components/settings-section.tsx";

export const HeaderImageForm = (s: SettingsPageState): JSX.Element | null =>
  s.storageEnabled ? (
    <PageBlock>
      {s.headerImageUrl && (
        <div>
          <img
            alt={t("settings.header_image_preview_alt")}
            class="listing-image-preview"
            src={getImageProxyUrl(s.headerImageUrl)}
          />
          <AdminSaveForm
            layout="inline"
            {...settingsFormTarget("headerImageDelete")}
            submitIcon="trash-2"
            submitLabel={t("admin.listings.remove_image")}
          />
        </div>
      )}
      <SettingsSection
        description={
          <p>
            <Raw
              html={t("settings.header_image_hint", {
                size: escapeHtml(formatBytes(MAX_IMAGE_SIZE)),
              })}
            />
          </p>
        }
        enctype="multipart/form-data"
        endpoint="headerImage"
        submitLabel={t("common.upload")}
        title={t("settings.header_image")}
      >
        <label>
          {s.headerImageUrl
            ? t("settings.replace_image")
            : t("settings.upload_image")}
          <input accept={IMAGE_UPLOAD_ACCEPT} name="headerImage" type="file" />
        </label>
      </SettingsSection>
    </PageBlock>
  ) : null;
